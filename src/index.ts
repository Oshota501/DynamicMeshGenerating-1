/**
 * dynamic-mesh-generating: GPU generated polygon meshes for three.js `WebGPURenderer`.
 *
 * - Height fields deform a fixed grid with travelling waves and an editable height map (seas, walls).
 * - Signed distance fields (spheres, boxes, planes, height surfaces and their combinations) are
 *   triangulated every frame with Marching Tetrahedra and drawn indirectly, so surfaces can merge and split.
 *
 * Both are created as {@link DynamicMeshGenerator} instances. Call `tick(timeSeconds)` every frame before rendering.
 * Shaders can read a height field mesh's heights directly with {@link DynamicMeshGenerator.sampleHeight}.
 *
 * @packageDocumentation
 */

export { DynamicMeshGenerator, validateGridSurface } from './dynamic-mesh/index.js'
export type { DynamicMeshGeneratorOptions, FloatNodeInput, GridSurface, HeightFieldSample } from './dynamic-mesh/index.js'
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
  heightBound,
  patchHeightMap,
  sampleHeightMap,
  validateHeightMap,
  validateHeightProfile,
} from './height-field/index.js'
export type { HeightMap, HeightMapPatch, HeightProfile, SurfaceOrientation, Wave } from './height-field/index.js'
export type { SdfMeshOptions } from './sdf-mesh/index.js'
