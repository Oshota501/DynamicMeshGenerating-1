/**
 * The trees: `DynamicInstances` holding every tree, and four `DynamicInstanceBatch` meshes (two
 * species × two levels of detail), each one draw call per render pass.
 *
 * - **On the GPU, every frame:** the update shader stands each tree on the terrain with the
 *   library's `sampleHeight()` and integrates a damped spring that bends the tree in travelling
 *   gusts. The bend and the gust are per-tree state that carries over to the next frame.
 * - **In the vertex shader:** the trunk bends with the spring state, and needles and leaves flutter
 *   from the time and the per-tree phase. Shadow passes run the same code, so shadows sway too.
 * - **Selection:** near trees use the detailed models, far trees the simple ones, chosen on the GPU
 *   from the distance to the camera. Far trees outside the view are skipped.
 *
 * @packageDocumentation
 */

import {
  BufferAttribute,
  ConeGeometry,
  CylinderGeometry,
  IcosahedronGeometry,
  MeshStandardNodeMaterial,
  Vector2,
  type BufferGeometry,
  type WebGPURenderer,
} from 'three/webgpu'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { attribute, cos, dot, float, max, min, sin, uniform, varyingProperty, vec2, vec3 } from 'three/tsl'
import { DynamicInstances, type DynamicInstanceBatch, type DynamicMeshGenerator, type InstanceVertexContext } from 'dynamic-mesh-generating'
import { hashLattice } from '../grassland/noise.js'
import { BROADLEAF, CONIFER, placeTrees, type TreePlacement } from './placement.js'

/** Linear RGB colours of the models, multiplied by the per-tree tint. */
const BARK: [number, number, number] = [0.09, 0.055, 0.035]
/** See {@link BARK}. */
const NEEDLES: [number, number, number] = [0.025, 0.07, 0.035]
/** See {@link BARK}. */
const LEAVES: [number, number, number] = [0.06, 0.13, 0.03]

/**
 * Prepares one part of a tree model: removes UVs and adds a vertex colour and a `sway` weight
 * (0 for the trunk, 1 for foliage), so parts can be merged into one geometry.
 *
 * @param geometry - The part, one unit tall models use y from 0 to 1.
 * @param rgb - Linear vertex colour.
 * @param sway - Flutter weight.
 * @param jitter - Relative random displacement along the normal, for organic shapes.
 * @param seed - Seed of the displacement.
 * @returns A non-indexed geometry with `position`, `normal`, `color` and `sway`.
 */
function part(geometry: BufferGeometry, rgb: [number, number, number], sway: number, jitter = 0, seed = 0): BufferGeometry {
  geometry.deleteAttribute('uv')
  let g = mergeVertices(geometry, 1e-4)
  if (jitter > 0) {
    const pos = g.getAttribute('position') as BufferAttribute
    g.computeVertexNormals()
    const nrm = g.getAttribute('normal') as BufferAttribute
    for (let i = 0; i < pos.count; i++) {
      const k = hashLattice(Math.round(pos.getX(i) * 1000), Math.round(pos.getY(i) * 1000) + Math.round(pos.getZ(i) * 777), seed) - 0.5
      pos.setXYZ(i, pos.getX(i) + nrm.getX(i) * k * jitter, pos.getY(i) + nrm.getY(i) * k * jitter, pos.getZ(i) + nrm.getZ(i) * k * jitter)
    }
  }
  g.computeVertexNormals()
  g = g.toNonIndexed()
  const count = g.getAttribute('position').count
  const colors = new Float32Array(count * 3)
  const pos = g.getAttribute('position') as BufferAttribute
  for (let i = 0; i < count; i++) {
    // Foliage is darker inside and lower down, where less light reaches.
    const shade = sway > 0 ? 0.7 + 0.45 * Math.min(1, Math.max(0, pos.getY(i))) : 1
    colors.set([rgb[0] * shade, rgb[1] * shade, rgb[2] * shade], i * 3)
  }
  g.setAttribute('color', new BufferAttribute(colors, 3))
  g.setAttribute('sway', new BufferAttribute(new Float32Array(count).fill(sway), 1))
  return g
}

/**
 * Builds a conifer one unit tall, rooted at the origin.
 *
 * @param detailed - Detailed (near) or simple (far) model.
 * @returns The merged geometry.
 */
function conifer(detailed: boolean): BufferGeometry {
  const parts = [part(new CylinderGeometry(0.012, 0.02, 0.3, detailed ? 7 : 5).translate(0, 0.15, 0), BARK, 0)]
  const tiers = detailed ? 6 : 2
  for (let i = 0; i < tiers; i++) {
    const t = i / tiers
    const base = 0.12 + t * 0.72
    const height = detailed ? 0.3 - t * 0.1 : 0.62 - t * 0.3
    const radius = 0.2 * (1 - t * 0.8)
    const cone = new ConeGeometry(radius, height, detailed ? 11 : 6, detailed ? 2 : 1).translate(0, base + height / 2, 0)
    parts.push(part(cone, NEEDLES, 1, detailed ? 0.025 : 0, 5 + i))
  }
  return mergeGeometries(parts)
}

/**
 * Builds a broadleaf tree one unit tall, rooted at the origin.
 *
 * @param detailed - Detailed (near) or simple (far) model.
 * @returns The merged geometry.
 */
function broadleaf(detailed: boolean): BufferGeometry {
  const parts = [part(new CylinderGeometry(0.026, 0.045, 0.5, detailed ? 7 : 5).translate(0, 0.25, 0), BARK, 0)]
  const blobs: [x: number, y: number, z: number, r: number][] = detailed
    ? [
        [0, 0.64, 0, 0.3],
        [0.24, 0.55, 0.06, 0.22],
        [-0.21, 0.57, 0.14, 0.21],
        [0.03, 0.53, -0.25, 0.21],
        [-0.15, 0.72, -0.14, 0.2],
        [0.16, 0.77, 0.15, 0.19],
        [0, 0.85, 0, 0.17],
      ]
    : [[0, 0.65, 0, 0.36]]
  blobs.forEach(([x, y, z, r], i) => {
    const blob = new IcosahedronGeometry(r, detailed ? 1 : 1).scale(1, 0.85, 1).translate(x, y, z)
    parts.push(part(blob, LEAVES, 1, detailed ? r * 0.35 : 0.08, 20 + i))
  })
  return mergeGeometries(parts)
}

/** Field declarations of the trees (a type alias, so it satisfies the field record constraint). */
type TreeAttributes = {
  /** {@link CONIFER} or {@link BROADLEAF}. */
  readonly species: { readonly type: 'float'; readonly values: Float32Array }
  /** Flutter phase in radians. */
  readonly phase: { readonly type: 'float'; readonly values: Float32Array }
  /** Natural sway frequency in radians per second. */
  readonly stiffness: { readonly type: 'float'; readonly values: Float32Array }
  /** Bend in radians at full wind. */
  readonly response: { readonly type: 'float'; readonly values: Float32Array }
  /** Colour multiplier. */
  readonly tint: { readonly type: 'vec3'; readonly values: Float32Array }
}

/** State declarations of the trees. */
type TreeState = {
  /** Bend of the crown in radians, as `(x, z)`. */
  readonly bend: { readonly type: 'vec2' }
  /** Rate of change of {@link bend}. */
  readonly bendVelocity: { readonly type: 'vec2' }
  /** Gust strength at the tree, from 0 to 1. */
  readonly gust: { readonly type: 'float' }
}

/** The forest's trees and the controls the page needs. */
export interface Forest {
  /** Every tree. */
  readonly trees: DynamicInstances<TreeAttributes, TreeState>
  /** The four batches, by name. */
  readonly batches: readonly { readonly name: string; readonly batch: DynamicInstanceBatch<TreeAttributes, TreeState> }[]
  /** CPU placement. */
  readonly placement: TreePlacement
  /** Wind strength uniform (1 is a breeze). */
  readonly windStrength: { value: number }
}

/** Damping ratio of the sway spring. */
const DAMPING = 0.11

/**
 * Creates the trees and their batches.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param terrain - The terrain height field; trees stand on it.
 * @param count - Number of trees requested.
 * @param lodDistance - Distance in metres where trees switch to the simple models.
 * @param wind - Initial wind strength.
 * @returns The forest.
 */
export function createForest(renderer: WebGPURenderer, terrain: DynamicMeshGenerator, count: number, lodDistance: number, wind: number): Forest {
  const placement = placeTrees(count)
  const windStrength = uniform(wind)
  const windDirection = uniform(new Vector2(0.86, -0.51).normalize())

  const trees = new DynamicInstances({
    renderer,
    count: placement.count,
    positions: placement.positions,
    orientations: placement.orientations,
    scales: placement.scales,
    attributes: {
      species: { type: 'float', values: placement.species },
      phase: { type: 'float', values: placement.phases },
      stiffness: { type: 'float', values: placement.stiffness },
      response: { type: 'float', values: placement.response },
      tint: { type: 'vec3', values: placement.tints },
    },
    state: { bend: { type: 'vec2' }, bendVelocity: { type: 'vec2' }, gust: { type: 'float' } },
    update: ({ position, scale, state, attributes, time, delta }) => {
      // Stand on the terrain: the GPU evaluates the terrain's own height field, no CPU copy.
      const ground = terrain.sampleHeight(position.x, position.z).height
      position.y.assign(ground.sub(scale.y.mul(0.015)))

      // Gust fronts travel downwind; a second, faster pattern breaks them up.
      const along = dot(position.xz, windDirection)
      const across = dot(position.xz, vec2(windDirection.y.negate(), windDirection.x))
      const front = sin(along.mul(0.035).sub(time.mul(1.15)).add(sin(across.mul(0.021).add(time.mul(0.17))).mul(2.2)))
      const ripple = sin(along.mul(0.09).sub(time.mul(2.3)).add(across.mul(0.05)))
      const gust = front.mul(0.5).add(0.5).mul(0.7).add(ripple.mul(0.5).add(0.5).mul(0.3)).pow(2)
      state.gust.assign(gust)

      // A damped spring pulls the crown towards the bend the wind pushes it to.
      const target = windDirection.mul(windStrength.mul(attributes.response).mul(gust.mul(0.75).add(0.25)))
      const omega = attributes.stiffness
      const step = min(max(delta, 0), 1 / 15).mul(0.5)
      for (let k = 0; k < 2; k++) {
        const acceleration = target.sub(state.bend).mul(omega.mul(omega)).sub(state.bendVelocity.mul(omega.mul(2 * DAMPING)))
        state.bendVelocity.addAssign(acceleration.mul(step))
        state.bend.addAssign(state.bendVelocity.mul(step))
      }
    },
  })

  const tint = varyingProperty('vec3', 'vForestTint')
  /**
   * Bends and flutters one vertex.
   *
   * @param context - Vertex context of the batch.
   * @returns The new position.
   */
  const sway = (context: InstanceVertexContext<TreeAttributes, TreeState>) => {
    const { geometryPosition: g, objectPosition, scale, state, attributes, time } = context
    tint.assign(attributes.tint)
    const h = g.y.clamp(0, 1)
    const height = scale.y
    // The trunk bends from the root: the displacement grows with the square of the height.
    const bend = state.bend.mul(height).mul(h.mul(h))
    // Needles and leaves flutter faster, more in gusts.
    const weight = attribute('sway', 'float')
    const amplitude = float(0.006).add(state.gust.mul(0.02)).mul(windStrength).mul(weight).mul(height)
    const p = attributes.phase
    const flutter = vec2(sin(time.mul(3.3).add(p).add(g.x.mul(23)).add(g.y.mul(11))), cos(time.mul(2.9).add(p.mul(1.7)).add(g.z.mul(19)).add(g.y.mul(13)))).mul(amplitude.mul(h))
    // Keep the crown's length: it sinks a little as it bends.
    const drop = dot(bend, bend).div(height.max(1)).mul(0.5)
    return { position: objectPosition.add(vec3(bend.x.add(flutter.x), drop.negate(), bend.y.add(flutter.y))) }
  }

  const models: [name: string, species: number, near: boolean, geometry: BufferGeometry][] = [
    ['conifer near', CONIFER, true, conifer(true)],
    ['conifer far', CONIFER, false, conifer(false)],
    ['broadleaf near', BROADLEAF, true, broadleaf(true)],
    ['broadleaf far', BROADLEAF, false, broadleaf(false)],
  ]
  const batches = models.map(([name, species, near, geometry]) => {
    const material = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 })
    material.colorNode = tint
    const batch = trees.createBatch({
      geometry,
      material,
      // Near trees are kept even behind the camera, so their shadows reach into the view.
      select: near
        ? ({ attributes, distance }) => attributes.species.equal(species).and(distance.lessThan(lodDistance))
        : ({ attributes, distance, inView, scale }) =>
            attributes.species.equal(species).and(distance.greaterThanEqual(lodDistance)).and(inView(scale.y.mul(0.75))),
      vertex: sway,
    })
    batch.castShadow = true
    batch.receiveShadow = true
    batch.name = name
    return { name, batch }
  })
  return { trees, batches, placement, windStrength }
}
