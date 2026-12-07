/**
 * Plain data types for contact queries.
 *
 * @packageDocumentation
 */

import type { Vec3 } from '../field/types.js'

/**
 * A sphere to test for contact, in world coordinates (the same space as `Object3D.matrixWorld`).
 */
export interface SphereQuery {
  /** Centre of the sphere in world coordinates, scene units. */
  readonly center: Vec3
  /** Positive radius in scene units. */
  readonly radius: number
}

/**
 * The contact between a query shape and a surface at one instant. Every vector is in world
 * coordinates and every length in scene units.
 *
 * Resolving the contact is up to the caller: moving the shape by `normal * penetration` separates
 * it, and the shape approaches the surface while `dot(shapeVelocity - surfaceVelocity, normal) < 0`.
 */
export interface Contact {
  /** The point of the surface closest to the sphere centre. */
  readonly point: Vec3
  /**
   * Unit surface normal at {@link point}, pointing out of the surface, towards the side the sphere
   * must move to. For a height field this is the side the height grows towards (`+Y` for an `xz`
   * surface, `+Z` for an `xy` surface, before the world transform), even when the sphere centre has
   * sunk below the surface.
   */
  readonly normal: Vec3
  /**
   * How deep the sphere overlaps the surface along {@link normal}: `radius - signedDistance`, where
   * the signed distance from the surface to the centre is negative below the surface. Always `>= 0`;
   * `0` means the sphere just touches. Larger than the radius when the centre is below the surface.
   */
  readonly penetration: number
  /**
   * Velocity of the surface material at {@link point}, in scene units per second. A height field
   * moves its vertices only along its height axis, so this is `∂height/∂t` along that axis.
   * Movement of the object's own transform is not included.
   */
  readonly surfaceVelocity: Vec3
}

/** Provides contact queries against a surface at a specified time. */
export interface Collidable {
  /**
   * Returns the contact with a sphere, if one exists.
   *
   * @param sphere - The sphere in world coordinates.
   * @param timeSeconds - Time in seconds, on the same clock passed to `DynamicMeshGenerator.tick()`.
   * @returns The contact, or `null` when the sphere does not touch the surface.
   */
  contactSphere(sphere: SphereQuery, timeSeconds: number): Contact | null
}

/**
 * Anything with a column major 4x4 matrix in `elements`, such as a three.js `Matrix4`.
 */
export interface MatrixLike {
  /** 16 numbers in column major order. */
  readonly elements: ArrayLike<number>
}
