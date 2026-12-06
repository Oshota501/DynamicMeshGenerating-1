/**
 * Generates the TSL compute shader that triangulates the zero surface of an SDF with Marching Tetrahedra.
 *
 * @packageDocumentation
 */

import * as TSL from 'three/tsl'
import type { Bounds3 } from '../field/types.js'
import { WORKGROUP_SIZE, uniqueName, type TslNode } from '../gpu/index.js'

/** TSL builders, untyped because the node graph is assembled dynamically from data. */
const {
  Fn,
  If,
  Return,
  abs,
  all,
  atomicAdd,
  cross,
  dot,
  float,
  instanceIndex,
  max,
  min,
  mix,
  normalize,
  select,
  uint,
  vec3,
  vec4,
} = TSL as TslNode

/** Largest magnitude treated as finite. Larger values, infinities and NaN skip the cell or triangle. */
const FINITE_LIMIT = 1e30

/**
 * The six tetrahedra around the cell diagonal `000`-`111`, as corner ids `x + 2y + 4z`.
 * Each is `000, e_i, e_i + e_j, 111` for an ordered pair of distinct axes `(i, j)`.
 */
export const TETRAHEDRA: ReadonlyArray<readonly [number, number, number, number]> = (() => {
  const axes = [1, 2, 4]
  const tets: Array<[number, number, number, number]> = []
  for (const i of axes) for (const j of axes) if (i !== j) tets.push([0, i, i | j, 7])
  return tets
})()

/** Inputs for {@link buildMarchingTetrahedra}. */
export interface MarchingTetrahedraInput {
  /** TSL function `(p: vec3) => float` evaluating the field. */
  readonly field: TslNode
  /** Sampled box. */
  readonly bounds: Bounds3
  /** Cell counts per axis. */
  readonly cells: readonly [number, number, number]
  /** Storage node (`vec4`) receiving vertex positions. */
  readonly positions: TslNode
  /** Storage node (`vec4`) receiving vertex normals. */
  readonly normals: TslNode
  /** Atomic `uint` storage node over the indirect draw arguments; element 0 is the vertex count. */
  readonly counter: TslNode
}

/**
 * Returns a TSL boolean expression that is true when every component of `v` is finite.
 *
 * @param v - TSL float or vec3.
 * @param isVector - Whether `v` is a vec3.
 * @returns TSL bool expression.
 */
function finite(v: TslNode, isVector: boolean): TslNode {
  return isVector ? all(abs(v).lessThan(vec3(FINITE_LIMIT))) : abs(v).lessThan(FINITE_LIMIT)
}

/**
 * Builds the compute node. One invocation handles one cell, evaluates the 8 shared corners,
 * splits the cell into 6 tetrahedra, emits up to 12 oriented triangles, reserves space with one
 * `atomicAdd` on the vertex count and writes positions and gradient normals.
 *
 * @param input - Field, grid and output buffers.
 * @returns The compute node, dispatched once per tick.
 */
export function buildMarchingTetrahedra(input: MarchingTetrahedraInput): TslNode {
  const { field, bounds, cells, positions, normals, counter } = input
  const [cx, cy, cz] = cells
  const cellCount = cx * cy * cz
  const step = [0, 1, 2].map((a) => ((bounds.max[a] as number) - (bounds.min[a] as number)) / (cells[a] as number))
  const minStep = Math.min(...step)
  const gradientDelta = minStep / 2
  const areaEpsilon = (minStep * minStep * 1e-7) ** 2

  /** `(p: vec3, fallback: vec3) => vec3`: normalised field gradient, or the fallback when it is degenerate. */
  const normalAt = Fn(([p, fallback]: TslNode[]) => {
    const dx = vec3(gradientDelta, 0, 0)
    const dy = vec3(0, gradientDelta, 0)
    const dz = vec3(0, 0, gradientDelta)
    const g = vec3(
      field(p.add(dx)).sub(field(p.sub(dx))),
      field(p.add(dy)).sub(field(p.sub(dy))),
      field(p.add(dz)).sub(field(p.sub(dz))),
    ).toVar()
    const lenSq = dot(g, g)
    const ok = lenSq.greaterThan(0).and(finite(g, true)).and(lenSq.lessThan(FINITE_LIMIT))
    return select(ok, normalize(g), fallback)
  }).setLayout({
    name: uniqueName('dmgNormal'),
    type: 'vec3',
    inputs: [
      { name: 'p', type: 'vec3' },
      { name: 'fallback', type: 'vec3' },
    ],
  })

  return Fn(() => {
    If(instanceIndex.greaterThanEqual(uint(cellCount)), () => {
      Return()
    })
    const ix = instanceIndex.mod(uint(cx)).toVar()
    const iy = instanceIndex.div(uint(cx)).mod(uint(cy)).toVar()
    const iz = instanceIndex.div(uint(cx * cy)).toVar()
    const origin = vec3(...bounds.min)
    const stepVec = vec3(...(step as [number, number, number]))

    // Corner positions are computed from integer grid coordinates so neighbouring cells agree exactly.
    const P: TslNode[] = []
    const F: TslNode[] = []
    for (let c = 0; c < 8; c++) {
      const g = vec3(float(ix.add(uint(c & 1))), float(iy.add(uint((c >> 1) & 1))), float(iz.add(uint((c >> 2) & 1))))
      const p = origin.add(g.mul(stepVec)).toVar(`p${c}`)
      P.push(p)
      F.push(field(p).toVar(`f${c}`))
    }
    let allFinite: TslNode = finite(F[0], false)
    for (let c = 1; c < 8; c++) allFinite = allFinite.and(finite(F[c], false))
    If(allFinite.not(), () => {
      Return()
    })

    /** Triangle slots: three corners, existence flag. */
    const slots: Array<{ a: TslNode; b: TslNode; c: TslNode; n: TslNode; valid: TslNode }> = []

    TETRAHEDRA.forEach((tet, t) => {
      const inside = tet.map((c) => F[c].lessThan(0))
      let bits: TslNode = uint(0)
      let n: TslNode = uint(0)
      inside.forEach((isIn, k) => {
        bits = bits.add(select(isIn, uint(1 << k), uint(0)))
        n = n.add(select(isIn, uint(1), uint(0)))
      })
      const mask = bits.toVar(`m${t}`)
      const count = n.toVar(`n${t}`)

      // Edge crossings with endpoints ordered by corner id so shared edges interpolate identically.
      const edge = (a: number, b: number): TslNode => {
        const lo = Math.min(tet[a] as number, tet[b] as number)
        const hi = Math.max(tet[a] as number, tet[b] as number)
        const flo = F[lo]
        const fhi = F[hi]
        return mix(P[lo], P[hi], flo.div(flo.sub(fhi))).toVar(`e${t}_${a}${b}`)
      }
      const e01 = edge(0, 1)
      const e02 = edge(0, 2)
      const e03 = edge(0, 3)
      const e12 = edge(1, 2)
      const e13 = edge(1, 3)
      const e23 = edge(2, 3)

      // One corner differs from the others: a single triangle around that corner.
      const odd = select(count.equal(uint(1)), mask, mask.bitXor(uint(15))).toVar(`o${t}`)
      const oa = select(odd.equal(uint(1)), e01, select(odd.equal(uint(2)), e01, select(odd.equal(uint(4)), e02, e03)))
      const ob = select(odd.equal(uint(1)), e02, select(odd.equal(uint(2)), e12, select(odd.equal(uint(4)), e12, e13)))
      const oc = select(odd.equal(uint(1)), e03, select(odd.equal(uint(2)), e13, e23))

      // Two inside, two outside: a quad through the four crossing edges, in cyclic order.
      const p0 = mask.equal(uint(3)).or(mask.equal(uint(12)))
      const p1 = mask.equal(uint(5)).or(mask.equal(uint(10)))
      const q0 = select(p0, e02, e01)
      const q1 = select(p0, e03, select(p1, e03, e02))
      const q2 = select(p0, e13, select(p1, e23, e23))
      const q3 = select(p0, e12, select(p1, e12, e13))

      const isQuad = count.equal(uint(2))
      const hasSurface = count.greaterThan(uint(0)).and(count.lessThan(uint(4)))

      // Direction from the inside corners to the outside corners, used to orient triangles.
      const nIn = float(max(count, uint(1)))
      const nOut = float(max(uint(4).sub(min(count, uint(4))), uint(1)))
      let outward: TslNode = vec3(0)
      tet.forEach((c, k) => {
        outward = outward.add(select(inside[k], P[c].div(nIn).negate(), P[c].div(nOut)))
      })
      const dirOut = outward.toVar(`d${t}`)

      const triangles: Array<[TslNode, TslNode, TslNode, TslNode]> = [
        [select(isQuad, q0, oa), select(isQuad, q1, ob), select(isQuad, q2, oc), hasSurface],
        [q0, q2, q3, isQuad],
      ]
      triangles.forEach(([a0, b0, c0, exists], s) => {
        const a = a0.toVar(`a${t}_${s}`)
        const b1 = b0.toVar(`b${t}_${s}`)
        const c1 = c0.toVar(`c${t}_${s}`)
        const raw = cross(b1.sub(a), c1.sub(a)).toVar(`r${t}_${s}`)
        const flip = dot(raw, dirOut).lessThan(0)
        const b = select(flip, c1, b1).toVar(`B${t}_${s}`)
        const c = select(flip, b1, c1).toVar(`C${t}_${s}`)
        const faceNormal = select(flip, raw.negate(), raw).toVar(`N${t}_${s}`)
        const area = dot(raw, raw)
        const valid = exists
          .and(area.greaterThan(areaEpsilon))
          .and(finite(a, true))
          .and(finite(b, true))
          .and(finite(c, true))
          .toVar(`v${t}_${s}`)
        slots.push({ a, b, c, n: faceNormal, valid })
      })
    })

    let validCount: TslNode = uint(0)
    for (const slot of slots) validCount = validCount.add(select(slot.valid, uint(3), uint(0)))
    const vertexTotal = validCount.toVar('vertexTotal')
    If(vertexTotal.equal(uint(0)), () => {
      Return()
    })
    const offset = atomicAdd(counter.element(0), vertexTotal).toVar('offset')
    for (const slot of slots) {
      If(slot.valid, () => {
        const fallback = normalize(slot.n).toVar()
        for (const p of [slot.a, slot.b, slot.c]) {
          positions.element(offset).assign(vec4(p, 1))
          normals.element(offset).assign(vec4(normalAt(p, fallback), 0))
          offset.addAssign(uint(1))
        }
      })
    }
  })().compute(cellCount, [WORKGROUP_SIZE])
}
