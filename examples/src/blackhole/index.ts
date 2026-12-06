/**
 * Building blocks of the black hole example.
 *
 * - `physics.ts`: Schwarzschild light bending, disk temperature and redshift (CPU reference, unit tested).
 * - `reference.ts`: CPU version of the per pixel ray setup, used by the tests.
 * - `disk.ts`: the accretion disk gas as a `DynamicMeshGenerator` height field baked into a texture.
 * - `sky.ts`: stars and galactic band, or a reference grid, behind the hole.
 * - `tracer.ts`: the full screen ray tracer that bends light around the hole.
 *
 * @packageDocumentation
 */

export { AccretionDisk, DISK_INNER_RADIUS, DISK_OUTER_RADIUS, TIME_SCALE } from './disk.js'
export {
  CRITICAL_IMPACT_PARAMETER,
  ISCO_RADIUS,
  PHOTON_SPHERE_RADIUS,
  diskRedshiftFactor,
  diskTemperature,
  impactParameter,
  shadowAngularRadius,
  traceOrbit,
} from './physics.js'
export type { OrbitFate, OrbitResult } from './physics.js'
export { traceRay } from './reference.js'
export type { DiskHit, RayResult, Vector3Tuple } from './reference.js'
export { skyRadiance } from './sky.js'
export { BlackHoleView } from './tracer.js'
export type { BlackHoleViewOptions } from './tracer.js'
