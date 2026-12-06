/**
 * Signed distance fields described as plain, JSON friendly data.
 * Negative values are inside, zero is the surface and positive values are outside.
 * Trees are validated with {@link validateSdfNode} and can be evaluated on the CPU with {@link evaluateSdf}.
 *
 * @packageDocumentation
 */

export type {
  BooleanNode,
  Bounds3,
  BoxNode,
  HeightSurfaceNode,
  PlaneNode,
  Quaternion,
  SdfNode,
  SmoothUnionNode,
  SphereNode,
  TransformNode,
  Vec2,
  Vec3,
} from './types.js'
export { evaluateSdf, sdfStructureKey, validateBounds, validateSdfNode } from './sdf.js'
