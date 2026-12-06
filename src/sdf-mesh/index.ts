/**
 * Triangulation of signed distance fields on the GPU with Marching Tetrahedra and indirect drawing.
 * Meshes are created with `DynamicMeshGenerator.fromSdf()`.
 *
 * @packageDocumentation
 */

export type { SdfMeshOptions } from './types.js'
export { MAX_TRIANGLES_PER_CELL, MAX_VERTICES_PER_CELL, SdfDriver, checkGridPrecision, sdfCapacity } from './sdf-driver.js'
export { TETRAHEDRA, buildMarchingTetrahedra, type MarchingTetrahedraInput } from './marching-tetrahedra.js'
