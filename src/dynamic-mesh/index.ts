/**
 * {@link DynamicMeshGenerator}: a three.js mesh regenerated on the GPU every frame,
 * either from a height field on a fixed grid or from a signed distance field.
 *
 * @packageDocumentation
 */

export {
  DynamicMeshGenerator,
  type DynamicMeshGeneratorOptions,
  type FloatNodeInput,
  type HeightFieldSample,
} from './dynamic-mesh-generator.js'
export { validateGridSurface, type GridSurface } from './height-grid.js'
