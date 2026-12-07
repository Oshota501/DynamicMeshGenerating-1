/**
 * dynamic-mesh-generating: GPU generated polygon meshes for three.js `WebGPURenderer`.
 *
 * - Height fields deform a fixed grid with travelling waves and an editable height map (seas, walls).
 * - Signed distance fields (spheres, boxes, planes, height surfaces and their combinations) are
 *   triangulated every frame with Marching Tetrahedra and drawn indirectly, so surfaces can merge and split.
 *
 * Both are created as {@link DynamicMeshGenerator} instances. Call `tick(timeSeconds)` every frame before rendering.
 * Shaders can read a height field mesh's heights directly with {@link DynamicMeshGenerator.sampleHeight}.
 * {@link DynamicMeshCollider} computes sphere contacts with the same height field on the CPU for physics.
 * {@link DynamicInstances} updates many instances of one model with a TSL compute shader and draws
 * them with {@link DynamicInstanceBatch} meshes, one instanced draw call per batch and render pass.
 *
 * @packageDocumentation
 */

export { DynamicMeshCollider } from './collision/index.js'
export type { Collidable, Contact, DynamicMeshColliderOptions, MatrixLike, SphereQuery } from './collision/index.js'
export { DynamicMeshGenerator, validateGridSurface } from './dynamic-mesh/index.js'
export type { DynamicMeshGeneratorOptions, FloatNodeInput, GridSurface, HeightFieldSample } from './dynamic-mesh/index.js'
export { DynamicInstanceBatch, DynamicInstances } from './instancing/index.js'
export type {
  DynamicInstancesOptions,
  InstanceBatchOptions,
  InstanceFieldNodes,
  InstanceFieldSpec,
  InstanceFieldSpecs,
  InstanceFieldType,
  InstanceFieldValue,
  InstanceFieldValues,
  InstanceNodes,
  InstanceSelectContext,
  InstanceUpdateContext,
  InstanceValues,
  InstanceVertexContext,
  InstanceVertexOutput,
} from './instancing/index.js'
export { evaluateSdf, sdfStructureKey, validateBounds, validateSdfNode } from './field/index.js'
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
} from './field/index.js'
export {
  evaluateHeight,
  evaluateHeightDerivatives,
  heightBound,
  patchHeightMap,
  sampleHeightMap,
  validateHeightMap,
  validateHeightProfile,
} from './height-field/index.js'
export type { HeightDerivatives, HeightMap, HeightMapPatch, HeightProfile, SurfaceOrientation, Wave } from './height-field/index.js'
export type { SdfMeshOptions } from './sdf-mesh/index.js'
