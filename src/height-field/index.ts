/**
 * Height fields: `height(u, v, t)` built from travelling sine waves and an editable height map.
 * The same {@link HeightProfile} drives grid meshes (`new DynamicMeshGenerator`) and
 * `heightSurface` nodes inside signed distance fields.
 *
 * @packageDocumentation
 */

export type { HeightMap, HeightMapPatch, HeightProfile, SurfaceOrientation, Wave } from './types.js'
export {
  evaluateHeight,
  heightBound,
  patchHeightMap,
  sampleHeightMap,
  validateHeightMap,
  validateHeightProfile,
} from './profile.js'
