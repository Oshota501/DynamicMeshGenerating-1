/**
 * Snow-covered boulders at the water's edge in the lower left of the view, made with
 * `DynamicMeshGenerator.fromSdf()`. Each boulder is a rotated block rounded by a sphere with
 * `smoothUnion`, and the boulders are joined with a wider `smoothUnion`, which fills the gaps
 * between them the way a blanket of snow does. A height map cannot overhang; the signed distance field can, so the
 * boulders bulge over the water where the swell laps at them.
 *
 * The shape never changes, so the mesh is triangulated once at start-up with `tick(0)`.
 *
 * @packageDocumentation
 */
import { Euler, Quaternion, type DataTexture, type WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator, type Bounds3, type SdfNode, type Vec3 } from 'dynamic-mesh-generating'
import type { LightBake } from './bake.js'
import { snowColor } from './snow.js'

/** One boulder: a rotated block rounded by a sphere, in metres and radians. */
export interface Boulder {
  /** Centre of the block. */
  readonly at: Vec3
  /** Half extents of the block. */
  readonly half: Vec3
  /** Rotation about the vertical axis. */
  readonly yaw: number
  /** Tilt about the block's long axis. */
  readonly tilt: number
}

/** Boulders along the water line, half sunk in the fjord. */
export const BOULDERS: readonly Boulder[] = [
  { at: [-7.6, -0.35, -13.4], half: [1.5, 0.95, 1.15], yaw: 0.5, tilt: 0.14 },
  { at: [-4.3, -0.45, -11.1], half: [0.85, 0.6, 0.7], yaw: -0.4, tilt: -0.22 },
  { at: [-10.9, -0.25, -16.6], half: [1.45, 1.05, 1.25], yaw: 1.1, tilt: 0.1 },
  { at: [-5.6, -0.55, -16.1], half: [0.7, 0.5, 0.6], yaw: 0.2, tilt: 0.3 },
  { at: [-12.3, 0, -13.1], half: [1.1, 0.85, 0.9], yaw: -0.3, tilt: -0.12 },
  { at: [-2.3, -0.6, -14.6], half: [0.55, 0.4, 0.5], yaw: 0.9, tilt: 0.2 },
]

/** The box sampled for the boulders' surface (16 cm cells). */
export const ROCK_BOUNDS: Bounds3 = { min: [-14.4, -1.2, -19.12], max: [-1.4, 1.68, -9.52] }
/** Cells of the sampling box along x, y and z. */
export const ROCK_CELLS: readonly [number, number, number] = [81, 18, 60]

/**
 * Rotation from yaw and tilt as a quaternion `[x, y, z, w]`.
 *
 * @param yaw - Rotation about y.
 * @param tilt - Rotation about z, applied first.
 * @returns The quaternion.
 */
function rotation(yaw: number, tilt: number): [number, number, number, number] {
  const q = new Quaternion().setFromEuler(new Euler(0, yaw, tilt, 'YXZ'))
  return [q.x, q.y, q.z, q.w]
}

/**
 * The signed distance field of every boulder. A block keeps flat, split faces; the sphere inside
 * it rounds the top, where the snow settles.
 *
 * @returns The field.
 */
export function boulderField(): SdfNode {
  const rocks = BOULDERS.map((b): SdfNode => {
    const block: SdfNode = { kind: 'transform', translation: b.at, rotation: rotation(b.yaw, b.tilt), child: { kind: 'box', halfExtents: b.half } }
    const crown: SdfNode = {
      kind: 'transform',
      translation: [b.at[0], b.at[1] + b.half[1] * 0.25, b.at[2]],
      child: { kind: 'sphere', radius: Math.min(b.half[0], b.half[2]) * 1.15 },
    }
    return { kind: 'smoothUnion', radius: 0.3, a: block, b: crown }
  })
  return rocks.reduce((a, b) => ({ kind: 'smoothUnion', radius: 0.45, a, b }))
}

/**
 * Creates the boulder mesh and triangulates it once.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param bake - The bank's light bake, for sky visibility at the boulders.
 * @param map - Its texture.
 * @returns The mesh.
 */
export function createRocks(renderer: WebGPURenderer, bake: LightBake, map: DataTexture): DynamicMeshGenerator {
  const rocks = DynamicMeshGenerator.fromSdf({ renderer, field: boulderField(), bounds: ROCK_BOUNDS, cells: ROCK_CELLS })
  rocks.material.lights = false
  rocks.material.colorNode = snowColor({
    bake, map, scale: 5, steepness: 0.33, hollows: 0, glitter: true, bump: 0.3, bumpSlope: 0.25, tideline: 0.6, softness: 0.05,
  })
  rocks.tick(0)
  return rocks
}
