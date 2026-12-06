/**
 * Building blocks of the black hole example.
 *
 * - `physics.ts`: Schwarzschild light bending, disk temperature and redshift (CPU reference, unit tested).
 * - `reference.ts`: CPU version of the per pixel ray setup, used by the tests.
 * - `disk.ts`: the accretion disk gas as a `DynamicMeshGenerator` height field baked into a texture.
 * - `sky.ts`: stars and galactic band, or a reference grid, behind the hole.
 * - `options.ts`: parsing and validation of the page's URL options (DOM free, unit tested).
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
export {
  BLACK_HOLE_QUALITY_NAMES,
  DEFAULT_BLACK_HOLE_QUALITY,
  DEFAULT_DISTANCE,
  DEFAULT_ELEVATION_DEG,
  MAX_DISTANCE,
  MAX_ELEVATION_DEG,
  MAX_SAMPLES_PER_AXIS,
  MIN_DISTANCE,
  MIN_SAMPLES_PER_AXIS,
  RAYS_PER_CSS_PIXEL,
  defaultSamplesPerAxis,
  isBlackHoleQuality,
  isSamplesPerAxis,
  parseBlackHoleOptions,
  qualityPixelRatio,
  qualitySamplesPerAxis,
} from './options.js'
export type { BlackHoleOptions, BlackHoleQuality, SamplesPerAxis } from './options.js'
export { skyRadiance } from './sky.js'
export { BlackHoleView } from './tracer.js'
export type { BlackHoleViewOptions } from './tracer.js'
