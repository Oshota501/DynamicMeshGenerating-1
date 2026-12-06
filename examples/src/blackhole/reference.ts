/**
 * CPU reference of the per pixel work in `tracer.ts`: sets up the orbital plane of a camera ray,
 * finds where it crosses the disk plane `y = 0` and where it ends. Used by the unit tests.
 *
 * @packageDocumentation
 */

import { traceOrbit, type OrbitFate } from './physics.js'

/** A 3D vector as a plain tuple. */
export type Vector3Tuple = readonly [x: number, y: number, z: number]

/** One place where a traced ray meets the disk. */
export interface DiskHit {
  /** Point on the disk plane in world units (`r_s`). */
  readonly point: Vector3Tuple
  /** Distance from the hole in `r_s`. */
  readonly radius: number
}

/** Result of {@link traceRay}. */
export interface RayResult {
  /** How the ray ended. */
  readonly fate: OrbitFate
  /** Direction towards the background sky for an escaping ray, `null` otherwise. */
  readonly skyDirection: Vector3Tuple | null
  /** Disk hits between the inner and outer radius, nearest first. */
  readonly diskHits: readonly DiskHit[]
  /** Photon angular momentum about the disk axis per unit energy (positive: moving with the gas). */
  readonly angularMomentum: number
}

/**
 * Builds the orthonormal basis of the plane a ray moves in: `e1` points from the hole to the camera,
 * `e2` is the ray direction made perpendicular to `e1`. A point at polar angle `φ` and radius `r`
 * is `r (cos φ e1 + sin φ e2)`.
 *
 * @param camera - Camera position relative to the hole.
 * @param dir - Unit ray direction.
 * @returns The basis, the camera distance and the cosine of the ray angle from `e1`.
 */
export function orbitalBasis(
  camera: Vector3Tuple,
  dir: Vector3Tuple,
): { e1: Vector3Tuple; e2: Vector3Tuple; radius: number; cosAlpha: number } {
  const radius = Math.hypot(...camera)
  const e1 = camera.map((c) => c / radius) as unknown as Vector3Tuple
  const cosAlpha = dir[0] * e1[0] + dir[1] * e1[1] + dir[2] * e1[2]
  const perp = dir.map((d, i) => d - cosAlpha * (e1[i] as number))
  const len = Math.hypot(...perp)
  let e2: Vector3Tuple
  if (len > 1e-6) {
    e2 = perp.map((p) => p / len) as unknown as Vector3Tuple
  } else {
    // A ray straight towards or away from the hole: any perpendicular works.
    const helper: Vector3Tuple = Math.abs(e1[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    const c: Vector3Tuple = [
      e1[1] * helper[2] - e1[2] * helper[1],
      e1[2] * helper[0] - e1[0] * helper[2],
      e1[0] * helper[1] - e1[1] * helper[0],
    ]
    const cl = Math.hypot(...c)
    e2 = c.map((x) => x / cl) as unknown as Vector3Tuple
  }
  return { e1, e2, radius, cosAlpha }
}

/**
 * Polar angle of the first crossing of the plane `y = 0` in `[0, π)`. The height along the orbit is
 * `y(φ) = e1.y cos φ + e2.y sin φ`, which is zero every `π`.
 *
 * @param e1 - First basis vector.
 * @param e2 - Second basis vector.
 * @returns The angle, or `NaN` when the orbit lies in the disk plane.
 */
export function firstDiskCrossing(e1: Vector3Tuple, e2: Vector3Tuple): number {
  if (Math.hypot(e1[1], e2[1]) < 1e-5) return Number.NaN
  const a = Math.atan2(e2[1], e1[1]) + Math.PI / 2
  return a - Math.PI * Math.floor(a / Math.PI)
}

/**
 * Traces one camera ray through the curved space around the hole.
 *
 * @param camera - Camera position relative to the hole, in `r_s`.
 * @param dir - Unit ray direction.
 * @param innerRadius - Inner disk radius in `r_s`.
 * @param outerRadius - Outer disk radius in `r_s`.
 * @returns The fate, sky direction, disk hits and photon angular momentum.
 */
export function traceRay(camera: Vector3Tuple, dir: Vector3Tuple, innerRadius: number, outerRadius: number): RayResult {
  const { e1, e2, radius, cosAlpha } = orbitalBasis(camera, dir)
  const first = firstDiskCrossing(e1, e2)
  const orbit = traceOrbit(radius, cosAlpha, first)
  /**
   * Point of the orbital plane.
   *
   * @param phi - Polar angle from `e1`.
   * @param r - Radius.
   * @returns The point in world coordinates.
   */
  const at = (phi: number, r: number): Vector3Tuple =>
    e1.map((a, i) => r * (Math.cos(phi) * a + Math.sin(phi) * (e2[i] as number))) as unknown as Vector3Tuple
  const diskHits: DiskHit[] = []
  orbit.crossingRadii.forEach((r, k) => {
    if (r >= innerRadius && r <= outerRadius) diskHits.push({ point: at(first + k * Math.PI, r), radius: r })
  })
  const sinAlpha = Math.max(Math.sqrt(Math.max(1 - cosAlpha * cosAlpha, 0)), 1e-5)
  const b = (radius * sinAlpha) / Math.sqrt(1 - 1 / radius)
  // The traced ray turns from e1 towards e2, so the real photon (travelling the other way) has
  // angular momentum -b (e1 × e2); its component along the disk axis +y is:
  const normalY = e1[2] * e2[0] - e1[0] * e2[2]
  return {
    fate: orbit.fate,
    skyDirection: orbit.fate === 'escaped' ? at(orbit.escapeAngle, 1) : null,
    diskHits,
    angularMomentum: -b * normalY,
  }
}
