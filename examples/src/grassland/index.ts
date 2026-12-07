/**
 * Building blocks of the grassland example: a breezy meadow of rolling green hills under a deep blue
 * sky with fair-weather cumulus.
 *
 * - {@link Terrain}: the hills, generated on the GPU by `DynamicMeshGenerator` from a height map.
 * - {@link Meadow}: instanced grass blades planted on the terrain and bent by travelling gusts.
 * - {@link Atmosphere}: physically based clear sky (Rayleigh, Mie and ozone scattering).
 * - {@link CloudLayer}: volumetric cumulus ray marched through procedural noise volumes.
 * - {@link SkyDome}: draws the sky and the clouds in a render pass of their own, skipping the march behind the hills.
 * - {@link SceneLighting}: sun, sky light, cloud shadows, aerial perspective and wind.
 * - {@link renderStill}: renders 4K / 8K PNG stills.
 * - {@link StillQueue}: queues still requests so that each is rendered in turn, in its own animation frame.
 * - {@link parseGrasslandSettings}: quality presets (grass density, sky resolution, cloud march length).
 *
 * @packageDocumentation
 */

export { Atmosphere, EARTH_RADIUS } from './atmosphere.js'
export type { AtmosphereOptions } from './atmosphere.js'
export { CloudLayer } from './clouds.js'
export type { CloudOptions } from './clouds.js'
export { GRASS_LEVELS, Meadow } from './grass.js'
export type { GrassLevel } from './grass.js'
export { SceneLighting } from './lighting.js'
export {
  CLOUD_STEPS_RANGE,
  DEFAULT_GRASSLAND_QUALITY,
  GRASSLAND_QUALITY,
  GRASSLAND_QUALITY_NAMES,
  GRASS_DENSITY_RANGE,
  SKY_SCALE_RANGE,
  bladeCount,
  isGrasslandQualityName,
  parseGrasslandSettings,
  scaleGrassLevels,
} from './quality.js'
export type { GrasslandQualityName, GrasslandQualityPreset, GrasslandSettings } from './quality.js'
export type { WindOptions } from './lighting.js'
export { SkyDome } from './sky.js'
export { blobToDataUrl, download, maxStillDimension, renderStill } from './still.js'
export type { StillOptions } from './still.js'
export { StillQueue } from './still-queue.js'
export type { StillQueueOptions, StillSize } from './still-queue.js'
export { TERRAIN_SEGMENTS, TERRAIN_SIZE, Terrain, terrainHeight } from './terrain.js'
export type { TslNode } from './tsl.js'
