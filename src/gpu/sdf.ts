/**
 * Compiles an {@link SdfNode} tree to a TSL function `(p: vec3) => float`.
 *
 * @packageDocumentation
 */

import { Fn, abs, clamp, dot, float, length, max, min, mix, uniform, vec3, vec4 } from 'three/tsl'
import type { SdfNode } from '../field/types.js'
import { sdfStructureKey } from '../field/sdf.js'
import { GpuHeightProfile } from './height.js'
import { type TslNode, uniqueName } from './tsl.js'

/** One compiled node: builds its TSL expression and can refresh its uniforms from new data. */
interface CompiledNode {
  /**
   * Builds the expression for the signed distance at `p`.
   *
   * @param p - TSL vec3 local point.
   * @returns TSL float expression.
   */
  build(p: TslNode): TslNode
  /**
   * Copies numeric values from a node with the same structure into the uniforms.
   *
   * @param node - Validated node of the same structure.
   */
  update(node: SdfNode): void
}

/**
 * Rotates `v` by the inverse of the unit quaternion `q`.
 *
 * @param q - TSL vec4 quaternion `(x, y, z, w)`.
 * @param v - TSL vec3 vector.
 * @returns TSL vec3 expression.
 */
function rotateInverse(q: TslNode, v: TslNode): TslNode {
  const u = q.xyz.negate()
  const t = u.cross(v).mul(2).toVar()
  return v.add(t.mul(q.w)).add(u.cross(t))
}

/**
 * GPU side state for one SDF tree. Numeric changes are pushed with {@link GpuSdfField.update};
 * a structural change needs a new instance.
 */
export class GpuSdfField {
  /** Structure key, see `sdfStructureKey`. */
  readonly key: string
  /** Height profiles used by `heightSurface` nodes, owned by this field. */
  readonly heightProfiles: GpuHeightProfile[] = []
  /** Root of the compiled tree. */
  private readonly root: CompiledNode
  /** Lazily created TSL function. */
  private fn: TslNode | null = null

  /**
   * Compiles a validated tree.
   *
   * @param node - Validated root node.
   * @param time - Float uniform holding the time in seconds.
   */
  constructor(node: SdfNode, time: TslNode) {
    this.key = sdfStructureKey(node)
    this.root = this.compile(node, time)
  }

  /**
   * Copies the numbers of a tree with the same structure key into the GPU uniforms and buffers.
   *
   * @param node - Validated root node.
   * @throws Error when the structure differs.
   */
  update(node: SdfNode): void {
    if (sdfStructureKey(node) !== this.key) throw new Error('SDF structure changed; rebuild instead')
    this.root.update(node)
  }

  /** Number of storage buffers the field binds in a shader. */
  get storageBufferCount(): number {
    return this.heightProfiles.reduce((n, h) => n + h.storageBufferCount, 0)
  }

  /**
   * Returns the TSL function `(p: vec3) => float`, emitted once per shader as a WGSL function.
   *
   * @returns The function node.
   */
  fieldFunction(): TslNode {
    if (!this.fn) {
      this.fn = Fn(([p]: TslNode[]) => this.root.build(p)).setLayout({
        name: uniqueName('dmgField'),
        type: 'float',
        inputs: [{ name: 'p', type: 'vec3' }],
      })
    }
    return this.fn
  }

  /** Frees GPU buffers owned by height surfaces in the tree. */
  dispose(): void {
    for (const h of this.heightProfiles) h.dispose()
    this.fn = null
  }

  /**
   * Recursively compiles one node.
   *
   * @param node - Validated node.
   * @param time - Float uniform holding the time in seconds.
   * @returns The compiled node.
   */
  private compile(node: SdfNode, time: TslNode): CompiledNode {
    switch (node.kind) {
      case 'sphere': {
        const radius = uniform(node.radius)
        return {
          build: (p) => length(p).sub(radius),
          update: (n) => { radius.value = (n as typeof node).radius },
        }
      }
      case 'box': {
        const half = uniform(vec3(...node.halfExtents))
        return {
          build: (p) => {
            const q = abs(p).sub(half).toVar()
            return length(max(q, vec3(0))).add(min(max(q.x, max(q.y, q.z)), float(0)))
          },
          update: (n) => { half.value.set(...(n as typeof node).halfExtents) },
        }
      }
      case 'plane': {
        const plane = uniform(vec4(...node.normal, node.offset))
        return {
          build: (p) => dot(plane.xyz, p).sub(plane.w),
          update: (n) => {
            const m = n as typeof node
            plane.value.set(...m.normal, m.offset)
          },
        }
      }
      case 'heightSurface': {
        const gpu = new GpuHeightProfile(node.profile, time)
        this.heightProfiles.push(gpu)
        const map = node.profile.heightMap
        const xz = node.orientation === 'xz'
        return {
          build: (p) => {
            const fn = gpu.heightFunction(map?.resolution[0] ?? 0, map?.resolution[1] ?? 0)
            return xz ? p.y.sub(fn(p.x, p.z).x) : p.z.sub(fn(p.x, p.y).x)
          },
          update: (n) => gpu.update((n as typeof node).profile),
        }
      }
      case 'transform': {
        const translation = uniform(vec3(...(node.translation ?? [0, 0, 0])))
        const rotation = uniform(vec4(...(node.rotation ?? [0, 0, 0, 1])))
        const scale = uniform(node.scale ?? 1)
        const child = this.compile(node.child, time)
        return {
          build: (p) => {
            const local = rotateInverse(rotation, p.sub(translation)).div(scale).toVar()
            return child.build(local).mul(scale)
          },
          update: (n) => {
            const m = n as typeof node
            translation.value.set(...(m.translation ?? [0, 0, 0]))
            rotation.value.set(...(m.rotation ?? [0, 0, 0, 1]))
            scale.value = m.scale ?? 1
            child.update(m.child)
          },
        }
      }
      case 'union':
      case 'intersection':
      case 'subtract': {
        const a = this.compile(node.a, time)
        const b = this.compile(node.b, time)
        const kind = node.kind
        return {
          build: (p) => {
            const va = a.build(p).toVar()
            const vb = b.build(p).toVar()
            if (kind === 'union') return min(va, vb)
            if (kind === 'intersection') return max(va, vb)
            return max(va, vb.negate())
          },
          update: (n) => {
            const m = n as typeof node
            a.update(m.a)
            b.update(m.b)
          },
        }
      }
      case 'smoothUnion': {
        const a = this.compile(node.a, time)
        const b = this.compile(node.b, time)
        const radius = uniform(node.radius)
        return {
          build: (p) => {
            const va = a.build(p).toVar()
            const vb = b.build(p).toVar()
            const h = clamp(float(0.5).add(float(0.5).mul(vb.sub(va)).div(radius)), 0, 1).toVar()
            return mix(vb, va, h).sub(radius.mul(h).mul(float(1).sub(h)))
          },
          update: (n) => {
            const m = n as typeof node
            radius.value = m.radius
            a.update(m.a)
            b.update(m.b)
          },
        }
      }
    }
  }
}
