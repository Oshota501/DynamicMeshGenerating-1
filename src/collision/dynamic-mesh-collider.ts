/**
 * {@link DynamicMeshCollider}: contact queries against a height field, evaluated on the CPU from
 * the same profile and time that drive a {@link DynamicMeshGenerator}.
 *
 * @packageDocumentation
 */

import type { Vec3 } from '../field/types.js'
import { evaluateHeightDerivatives, requireFinite, requirePositive, requireTuple, validateHeightProfile } from '../height-field/profile.js'
import type { HeightProfile } from '../height-field/types.js'
import { validateGridSurface, type GridSurface } from '../dynamic-mesh/height-grid.js'
import type { DynamicMeshGenerator } from '../dynamic-mesh/dynamic-mesh-generator.js'
import type { Collidable, Contact, MatrixLike, SphereQuery } from './types.js'

/** Options for `new DynamicMeshCollider(options)`. */
export interface DynamicMeshColliderOptions {
  /** The grid of the surface: its orientation and, when {@link bounded}, its extent. */
  readonly surface: GridSurface
  /** Waves and optional height map. Replace later with {@link DynamicMeshCollider.setProfile}. */
  readonly profile: HeightProfile
  /**
   * Local to world transform, for example `mesh.matrixWorld`. It must be a rotation, a translation
   * and one positive uniform scale (no shear, mirroring or non uniform scale). The matrix is copied;
   * replace it later with {@link DynamicMeshCollider.setMatrixWorld}. Defaults to the identity.
   */
  readonly matrixWorld?: MatrixLike
  /**
   * When `true` (the default) only contacts whose surface point lies on the grid, inside
   * `±size / 2` around the local origin, are reported, so objects fall off the edge of the drawn mesh.
   * When `false` the surface continues forever, as the height function does.
   */
  readonly bounded?: boolean
}

/** Relative tolerance used when checking that a matrix is a similarity transform. */
const MATRIX_TOLERANCE = 1e-4
/** Maximum number of closest point iterations. */
const MAX_ITERATIONS = 24
/** Convergence threshold for the closest point iteration, relative to the sphere radius. */
const CONVERGENCE = 1e-7

/** A validated similarity transform: `world = scale * R * local + t`. */
interface Similarity {
  /** Column major 4x4 matrix. */
  readonly m: readonly number[]
  /** Uniform scale. */
  readonly scale: number
}

/** The identity transform. */
const IDENTITY: Similarity = Object.freeze({
  m: Object.freeze([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
  scale: 1,
})

/**
 * Validates a matrix as a similarity transform (rotation, translation, positive uniform scale).
 *
 * @param matrix - The matrix to check.
 * @param name - Human readable path used in error messages.
 * @returns The copied matrix and its scale.
 * @throws RangeError when the matrix is not finite, is projective, shears, mirrors or scales non uniformly.
 */
function validateSimilarity(matrix: MatrixLike, name: string): Similarity {
  if (typeof matrix !== 'object' || matrix === null || matrix.elements === undefined) {
    throw new RangeError(`${name} must be an object with 16 elements, such as a three.js Matrix4`)
  }
  const m = requireTuple(Array.from(matrix.elements), 16, `${name}.elements`)
  const e = (i: number): number => m[i] ?? 0
  if (Math.abs(e(3)) + Math.abs(e(7)) + Math.abs(e(11)) > MATRIX_TOLERANCE || Math.abs(e(15) - 1) > MATRIX_TOLERANCE) {
    throw new RangeError(`${name} must be an affine transform (last row 0, 0, 0, 1)`)
  }
  const col = (c: number): Vec3 => [e(c * 4), e(c * 4 + 1), e(c * 4 + 2)]
  const [a, b, c] = [col(0), col(1), col(2)]
  const scale = Math.hypot(...a)
  if (!(scale > 0)) throw new RangeError(`${name} must have a positive scale`)
  const tol = MATRIX_TOLERANCE * scale * scale
  const lengthsEqual = Math.abs(dot(b, b) - scale * scale) <= tol && Math.abs(dot(c, c) - scale * scale) <= tol
  const orthogonal = Math.abs(dot(a, b)) <= tol && Math.abs(dot(a, c)) <= tol && Math.abs(dot(b, c)) <= tol
  if (!lengthsEqual || !orthogonal) {
    throw new RangeError(`${name} must be a rotation, a translation and a uniform scale (no shear or non uniform scale)`)
  }
  if (dot(cross(a, b), c) <= 0) throw new RangeError(`${name} must not mirror (negative determinant)`)
  return Object.freeze({ m: Object.freeze(m), scale })
}

/**
 * Dot product.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a · b`.
 */
function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * Cross product.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a × b`.
 */
function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** Where the surface, the profile and the transform come from. */
interface ColliderSource {
  /** Returns the grid. */
  surface(): GridSurface
  /** Returns the profile. */
  profile(): HeightProfile
  /** Returns the transform. */
  transform(): Similarity
}

/**
 * Contact queries against a height field surface: the same `height(u, v, t)` that a
 * {@link DynamicMeshGenerator} created with `new DynamicMeshGenerator(...)` draws, evaluated on the
 * CPU from its waves, height map and time, so nothing is read back from the GPU.
 *
 * - **Coordinates:** queries and results are in world coordinates. The surface lies in its local
 *   space exactly as the mesh does (`u, v` along local `x, z` with height along `+y` for an `xz`
 *   surface; `u, v` along `x, y` with height along `+z` for `xy`) and is placed in the world by
 *   {@link DynamicMeshColliderOptions.matrixWorld}.
 * - **Time:** seconds, on the same clock passed to `DynamicMeshGenerator.tick()`. Pass the time of
 *   the physics step, which need not be the time of the last rendered frame.
 * - **Normal:** points out of the surface towards growing height, so a sphere is pushed up out of
 *   a floor even when its centre has sunk below it.
 * - **Responsibility:** the collider only computes contacts. Gravity, friction, restitution and
 *   integrating positions and velocities belong to the caller or to a physics engine.
 *
 * The closest surface point is found by iterated projection onto tangent planes. It is exact on
 * planes and converges on smooth waves; on surfaces folded more tightly than the sphere radius
 * the contact is the nearest local minimum of the distance.
 *
 * @example
 * ```ts
 * const floor = new DynamicMeshGenerator({ renderer, surface, profile })
 * scene.add(floor)
 * floor.updateMatrixWorld()
 * const collider = DynamicMeshCollider.fromMesh(floor)
 *
 * // Inside a fixed time step:
 * const contact = collider.contactSphere({ center: [x, y, z], radius: 0.3 }, time)
 * if (contact) {
 *   // Push the ball out along contact.normal by contact.penetration and remove the velocity
 *   // component, relative to contact.surfaceVelocity, that points into the surface.
 * }
 * ```
 */
export class DynamicMeshCollider implements Collidable {
  /** Whether contacts are limited to the grid extent. */
  readonly bounded: boolean
  /** Where the surface data comes from. */
  private readonly source: ColliderSource
  /** Own grid, when not reading a mesh. */
  private ownSurface: GridSurface | null = null
  /** Own profile, when not reading a mesh. */
  private ownProfile: HeightProfile | null = null
  /** Own transform, when not reading a mesh. */
  private ownTransform: Similarity = IDENTITY
  /** The mesh this collider follows, when created with {@link fromMesh}. */
  private readonly mesh: DynamicMeshGenerator | null

  /**
   * Creates a collider from plain data.
   *
   * @param options - Grid, profile, optional transform and edge behaviour.
   * @throws RangeError when an option is invalid.
   */
  constructor(options: DynamicMeshColliderOptions)
  /**
   * Internal: creates a collider that follows a mesh. Use {@link DynamicMeshCollider.fromMesh}.
   *
   * @param options - Ignored grid, profile and transform; only `bounded` is used.
   * @param mesh - The mesh to follow.
   */
  constructor(options: DynamicMeshColliderOptions | { readonly bounded?: boolean }, mesh: DynamicMeshGenerator)
  /**
   * Implementation shared by both construction paths.
   *
   * @param options - Collider options.
   * @param mesh - Mesh to follow, if any.
   */
  constructor(options: DynamicMeshColliderOptions | { readonly bounded?: boolean }, mesh?: DynamicMeshGenerator) {
    if (typeof options !== 'object' || options === null) throw new RangeError('options must be an object')
    if (options.bounded !== undefined && typeof options.bounded !== 'boolean') {
      throw new RangeError('bounded must be a boolean')
    }
    this.bounded = options.bounded ?? true
    this.mesh = mesh ?? null
    if (mesh) {
      this.source = {
        surface: () => mesh.gridSurface ?? this.meshError(),
        profile: () => mesh.heightProfile ?? this.meshError(),
        transform: () => validateSimilarity(mesh.matrixWorld, 'mesh.matrixWorld'),
      }
    } else {
      const own = options as DynamicMeshColliderOptions
      this.ownSurface = validateGridSurface(own.surface)
      this.ownProfile = validateHeightProfile(own.profile)
      if (own.matrixWorld !== undefined) this.ownTransform = validateSimilarity(own.matrixWorld, 'matrixWorld')
      this.source = {
        surface: () => this.ownSurface as GridSurface,
        profile: () => this.ownProfile as HeightProfile,
        transform: () => this.ownTransform,
      }
    }
  }

  /**
   * Creates a collider that follows a height field mesh. Every query reads the mesh's latest
   * profile (including one passed to `setProfile()` but not yet ticked) and its current
   * `matrixWorld`, so call `mesh.updateMatrixWorld()` after moving the mesh.
   *
   * @param mesh - A height field mesh created with `new DynamicMeshGenerator(...)`.
   * @param options - `bounded`: see {@link DynamicMeshColliderOptions.bounded}. Defaults to `true`.
   * @returns A new collider.
   * @throws Error when the mesh was created with `DynamicMeshGenerator.fromSdf()`.
   */
  static fromMesh(mesh: DynamicMeshGenerator, options: { readonly bounded?: boolean } = {}): DynamicMeshCollider {
    if (typeof mesh !== 'object' || mesh === null || mesh.gridSurface === null || mesh.gridSurface === undefined) {
      throw new Error('DynamicMeshCollider.fromMesh() needs a height field mesh created with new DynamicMeshGenerator()')
    }
    return new DynamicMeshCollider(options, mesh)
  }

  /**
   * Replaces the waves and height map. Takes effect for the next query.
   *
   * @param profile - The new profile. A validated snapshot is kept.
   * @throws Error when the collider follows a mesh (call `mesh.setProfile()` instead).
   * @throws RangeError when the profile is invalid.
   */
  setProfile(profile: HeightProfile): void {
    if (this.mesh) throw new Error('this collider follows a mesh: call setProfile() on the mesh instead')
    this.ownProfile = validateHeightProfile(profile)
  }

  /**
   * Replaces the local to world transform. Takes effect for the next query.
   *
   * @param matrixWorld - Rotation, translation and uniform scale, for example a three.js `Matrix4`.
   * @throws Error when the collider follows a mesh (move the mesh and call `updateMatrixWorld()` instead).
   * @throws RangeError when the matrix is not a similarity transform.
   */
  setMatrixWorld(matrixWorld: MatrixLike): void {
    if (this.mesh) throw new Error('this collider follows a mesh: move the mesh and call updateMatrixWorld() instead')
    this.ownTransform = validateSimilarity(matrixWorld, 'matrixWorld')
  }

  /**
   * Returns the contact between a sphere and the surface at a given time.
   *
   * @param sphere - Centre (world coordinates) and positive radius, in scene units.
   * @param timeSeconds - Finite time in seconds, on the clock passed to `DynamicMeshGenerator.tick()`.
   * @returns The contact, or `null` when the sphere is clear of the surface (or, when
   *   {@link bounded}, its closest surface point lies outside the grid).
   * @throws RangeError when the sphere or the time is invalid.
   */
  contactSphere(sphere: SphereQuery, timeSeconds: number): Contact | null {
    if (typeof sphere !== 'object' || sphere === null) throw new RangeError('sphere must be an object')
    const center = requireTuple(sphere.center, 3, 'sphere.center')
    const radius = requirePositive(sphere.radius, 'sphere.radius')
    const time = requireFinite(timeSeconds, 'timeSeconds')
    const surface = this.source.surface()
    const profile = this.source.profile()
    const { m, scale } = this.source.transform()
    const xz = surface.orientation === 'xz'

    // World to local: local = Rᵀ (p - t) / scale, with the columns of the matrix equal to scale * R.
    const rel: Vec3 = [(center[0] ?? 0) - (m[12] ?? 0), (center[1] ?? 0) - (m[13] ?? 0), (center[2] ?? 0) - (m[14] ?? 0)]
    const s2 = scale * scale
    const local: Vec3 = [
      ((m[0] ?? 0) * rel[0] + (m[1] ?? 0) * rel[1] + (m[2] ?? 0) * rel[2]) / s2,
      ((m[4] ?? 0) * rel[0] + (m[5] ?? 0) * rel[1] + (m[6] ?? 0) * rel[2]) / s2,
      ((m[8] ?? 0) * rel[0] + (m[9] ?? 0) * rel[1] + (m[10] ?? 0) * rel[2]) / s2,
    ]
    const r = radius / scale
    // Local (x, y, z) to surface (u, v, w).
    const cu = local[0]
    const cv = xz ? local[2] : local[1]
    const cw = xz ? local[1] : local[2]

    // Closest point by iterated projection of the centre onto the tangent plane.
    let u = cu
    let v = cv
    let d = evaluateHeightDerivatives(profile, u, v, time)
    for (let i = 0; i < MAX_ITERATIONS; i++) {
      const len = Math.hypot(d.du, 1, d.dv)
      const nu = -d.du / len
      const nw = 1 / len
      const nv = -d.dv / len
      const dist = (cu - u) * nu + (cw - d.height) * nw + (cv - v) * nv
      const nextU = cu - dist * nu
      const nextV = cv - dist * nv
      const step = Math.hypot(nextU - u, nextV - v)
      u = nextU
      v = nextV
      d = evaluateHeightDerivatives(profile, u, v, time)
      if (step <= CONVERGENCE * Math.max(r, 1)) break
    }
    const len = Math.hypot(d.du, 1, d.dv)
    const n = { u: -d.du / len, w: 1 / len, v: -d.dv / len }
    const signed = (cu - u) * n.u + (cw - d.height) * n.w + (cv - v) * n.v
    const penetration = r - signed
    if (penetration < 0) return null
    if (this.bounded) {
      const [hu, hv] = [surface.size[0] / 2, surface.size[1] / 2]
      const eps = 1e-9 * Math.max(hu, hv)
      if (Math.abs(u) > hu + eps || Math.abs(v) > hv + eps) return null
    }

    // Surface (u, v, w) back to local (x, y, z), then to world.
    const toLocal = (a: number, b: number, w: number): Vec3 => (xz ? [a, w, b] : [a, b, w])
    const linear = (p: Vec3): Vec3 => [
      (m[0] ?? 0) * p[0] + (m[4] ?? 0) * p[1] + (m[8] ?? 0) * p[2],
      (m[1] ?? 0) * p[0] + (m[5] ?? 0) * p[1] + (m[9] ?? 0) * p[2],
      (m[2] ?? 0) * p[0] + (m[6] ?? 0) * p[1] + (m[10] ?? 0) * p[2],
    ]
    const p = linear(toLocal(u, v, d.height))
    const nWorld = linear(toLocal(n.u, n.v, n.w))
    return {
      point: [p[0] + (m[12] ?? 0), p[1] + (m[13] ?? 0), p[2] + (m[14] ?? 0)],
      normal: [nWorld[0] / scale, nWorld[1] / scale, nWorld[2] / scale],
      penetration: penetration * scale,
      surfaceVelocity: linear(toLocal(0, 0, d.dt)),
    }
  }

  /**
   * Throws because the followed mesh is not a height field mesh.
   *
   * @returns Never.
   * @throws Error always.
   */
  private meshError(): never {
    throw new Error('the mesh followed by this collider is not a height field mesh')
  }
}
