/**
 * Plain data types that describe signed distance fields (SDFs).
 *
 * @packageDocumentation
 */

import type { HeightProfile, SurfaceOrientation } from '../height-field/types.js'

/** A two component vector, in scene length units unless stated otherwise. */
export type Vec2 = readonly [x: number, y: number]

/** A three component vector, in scene length units unless stated otherwise. */
export type Vec3 = readonly [x: number, y: number, z: number]

/** A unit quaternion stored as `[x, y, z, w]`. */
export type Quaternion = readonly [x: number, y: number, z: number, w: number]

/** An axis aligned box in local coordinates. Every axis must satisfy `min < max`. */
export interface Bounds3 {
  /** The minimum corner of the box. */
  readonly min: Vec3
  /** The maximum corner of the box. */
  readonly max: Vec3
}

/** A sphere centred on the origin. The value is `length(p) - radius`. */
export interface SphereNode {
  /** Discriminator. */
  readonly kind: 'sphere'
  /** Positive radius in scene units. */
  readonly radius: number
}

/** An axis aligned box centred on the origin. */
export interface BoxNode {
  /** Discriminator. */
  readonly kind: 'box'
  /** Positive distance from the centre to each face, per axis. */
  readonly halfExtents: Vec3
}

/** An infinite half space. The value is `dot(normal, p) - offset`. */
export interface PlaneNode {
  /** Discriminator. */
  readonly kind: 'plane'
  /** Unit normal pointing to the outside (positive side). */
  readonly normal: Vec3
  /** Signed distance of the plane from the origin along `normal`. */
  readonly offset: number
}

/** A half space bounded by an animated height field. The value is `w - height(u, v, t)`. */
export interface HeightSurfaceNode {
  /** Discriminator. */
  readonly kind: 'heightSurface'
  /** How the local point maps to `(u, v, w)`. */
  readonly orientation: SurfaceOrientation
  /** Waves and optional height map that define `height(u, v, t)`. */
  readonly profile: HeightProfile
}

/** Places a child node with a translation, rotation and uniform scale. */
export interface TransformNode {
  /** Discriminator. */
  readonly kind: 'transform'
  /** Translation applied last. Defaults to `[0, 0, 0]`. */
  readonly translation?: Vec3
  /** Unit quaternion rotation. Defaults to identity. */
  readonly rotation?: Quaternion
  /** Positive uniform scale applied first. Defaults to `1`. */
  readonly scale?: number
  /** The transformed child. */
  readonly child: SdfNode
}

/** A boolean combination of two nodes: `min`, `max` or `max(a, -b)`. */
export interface BooleanNode {
  /** `union` = `min(a, b)`, `intersection` = `max(a, b)`, `subtract` = `max(a, -b)`. */
  readonly kind: 'union' | 'intersection' | 'subtract'
  /** First operand. */
  readonly a: SdfNode
  /** Second operand. */
  readonly b: SdfNode
}

/** A polynomial smooth minimum of two nodes. */
export interface SmoothUnionNode {
  /** Discriminator. */
  readonly kind: 'smoothUnion'
  /** First operand. */
  readonly a: SdfNode
  /** Second operand. */
  readonly b: SdfNode
  /** Positive blend radius `k` in scene units. */
  readonly radius: number
}

/** Any node of a signed distance field tree. Negative values are inside, zero is the surface. */
export type SdfNode =
  | SphereNode
  | BoxNode
  | PlaneNode
  | HeightSurfaceNode
  | TransformNode
  | BooleanNode
  | SmoothUnionNode
