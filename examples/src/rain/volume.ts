/**
 * The space the rain falls through and the starting state of every background drop. The volume
 * widens with the distance from the camera like the view does, so drops are not wasted outside the
 * picture. The same shape is used by the GPU update when a drop leaves the bottom and starts again
 * at the top.
 *
 * @packageDocumentation
 */

import { terminalSpeed } from './script.js'

/** The camera looks along `-z` from this depth. */
export const CAMERA_Z = 3.6
/** Nearest depth (distance along `-z` from the camera) of a background drop. */
export const MIN_DEPTH = 1.8
/** Farthest depth of a background drop. */
export const MAX_DEPTH = 42
/** Horizontal half size of the volume: `WIDTH_SLOPE * depth + WIDTH_BASE`. */
export const WIDTH_SLOPE = 0.85
/** See {@link WIDTH_SLOPE}. */
export const WIDTH_BASE = 0.8
/** Vertical half size of the volume: `HEIGHT_SLOPE * depth + HEIGHT_BASE`. */
export const HEIGHT_SLOPE = 0.42
/** See {@link HEIGHT_SLOPE}. */
export const HEIGHT_BASE = 0.6
/** World `z` range kept free of background drops, so none passes through a scripted merge. */
export const HERO_BAND: readonly [min: number, max: number] = Object.freeze([-0.75, 0.35] as const)

/**
 * Horizontal half size of the volume at a depth.
 *
 * @param depth - Distance from the camera along `-z`.
 * @returns Half width in scene units.
 */
export function volumeHalfWidth(depth: number): number {
  return WIDTH_SLOPE * depth + WIDTH_BASE
}

/**
 * Vertical half size of the volume at a depth.
 *
 * @param depth - Distance from the camera along `-z`.
 * @returns Half height in scene units.
 */
export function volumeHalfHeight(depth: number): number {
  return HEIGHT_SLOPE * depth + HEIGHT_BASE
}

/** Starting state of the background drops. */
export interface DropPlacement {
  /** Number of drops. */
  readonly count: number
  /** `x, y, z` per drop. */
  readonly positions: Float32Array
  /** Radius per drop. */
  readonly radii: Float32Array
  /** Terminal fall speed per drop. */
  readonly speeds: Float32Array
}

/**
 * Small deterministic random number generator (mulberry32).
 *
 * @param seed - 32 bit seed.
 * @returns A function returning numbers in `[0, 1)`.
 */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Places the background drops. Depths follow a density that grows with the distance (as the view
 * does, a little less), so near spheres are few and far streaks many. Smaller drops are more common
 * and fall more slowly.
 *
 * @param count - Number of drops, a non-negative integer.
 * @returns Positions, radii and terminal speeds.
 */
export function placeDrops(count: number): DropPlacement {
  const rand = random(0x5eed)
  const positions = new Float32Array(count * 3)
  const radii = new Float32Array(count)
  const speeds = new Float32Array(count)
  // Inverse transform sampling of a density ∝ depth^1.5.
  const lo = MIN_DEPTH ** 2.5
  const hi = MAX_DEPTH ** 2.5
  for (let i = 0; i < count; i++) {
    let z = 0
    do {
      const depth = (lo + (hi - lo) * rand()) ** (1 / 2.5)
      z = CAMERA_Z - depth
    } while (z >= HERO_BAND[0] && z <= HERO_BAND[1])
    const depth = CAMERA_Z - z
    positions[i * 3] = (rand() * 2 - 1) * volumeHalfWidth(depth)
    positions[i * 3 + 1] = (rand() * 2 - 1) * volumeHalfHeight(depth)
    positions[i * 3 + 2] = z
    const r = 0.018 + 0.05 * rand() ** 2
    radii[i] = r
    speeds[i] = terminalSpeed(r) * (0.9 + 0.2 * rand())
  }
  return { count, positions, radii, speeds }
}
