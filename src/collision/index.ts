/**
 * Contact queries against dynamic surfaces. {@link DynamicMeshCollider} evaluates the height field
 * of a `DynamicMeshGenerator` on the CPU and reports sphere contacts through the
 * {@link Collidable} interface; integrating motion is left to the caller or a physics engine.
 *
 * @packageDocumentation
 */

export { DynamicMeshCollider, type DynamicMeshColliderOptions } from './dynamic-mesh-collider.js'
export type { Collidable, Contact, MatrixLike, SphereQuery } from './types.js'
