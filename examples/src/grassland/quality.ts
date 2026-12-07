/**
 * Quality presets of the grassland example. A preset sets the grass density, the resolution at which
 * the sky and the clouds are drawn and the cloud march length together; `?quality=low|medium|high`
 * selects one and `?grass`, `?sky` and `?steps` override single values. Parsing is free of the DOM
 * so it can be unit tested, and every value it returns is finite and in range.
 *
 * @packageDocumentation
 */

import type { GrassLevel } from './grass.js'

/** Name of a quality preset. */
export type GrasslandQualityName = 'low' | 'medium' | 'high'

/** Preset names in order of increasing cost, as shown in the page's selector. */
export const GRASSLAND_QUALITY_NAMES: readonly GrasslandQualityName[] = ['low', 'medium', 'high']

/** Preset used when `?quality` is absent or invalid. */
export const DEFAULT_GRASSLAND_QUALITY: GrasslandQualityName = 'medium'

/** The rendering parameters a preset sets. */
export interface GrasslandQualityPreset {
  /** Blades per square metre relative to the medium preset (about 610 000 blades in all at `1`). */
  readonly grassDensity: number
  /**
   * Sky and cloud pixels per CSS pixel along each axis. `1` marches the clouds once per CSS pixel,
   * `2` once per device pixel on a 2× screen. Never more than the canvas's own pixels.
   */
  readonly skyPerCssPixel: number
  /** Largest number of cloud ray march iterations per pixel. */
  readonly cloudSteps: number
}

/** The presets. Medium matches the example's behaviour before presets existed. */
export const GRASSLAND_QUALITY: Readonly<Record<GrasslandQualityName, GrasslandQualityPreset>> = {
  low: { grassDensity: 0.4, skyPerCssPixel: 0.5, cloudSteps: 192 },
  medium: { grassDensity: 1, skyPerCssPixel: 1, cloudSteps: 320 },
  high: { grassDensity: 1.6, skyPerCssPixel: 2, cloudSteps: 320 },
}

/** Accepted range of `?grass`, the grass density relative to the medium preset. */
export const GRASS_DENSITY_RANGE: readonly [min: number, max: number] = [0.1, 3]
/** Accepted range of `?sky`, the sky pass resolution relative to the canvas. */
export const SKY_SCALE_RANGE: readonly [min: number, max: number] = [0.1, 1]
/** Accepted range of `?steps`, the cloud march iterations. */
export const CLOUD_STEPS_RANGE: readonly [min: number, max: number] = [16, 1024]

/** Validated quality settings of the grassland example. */
export interface GrasslandSettings {
  /** Selected preset. */
  readonly quality: GrasslandQualityName
  /** Grass density relative to the medium preset, in {@link GRASS_DENSITY_RANGE}. */
  readonly grassDensity: number
  /** Resolution scale of the sky pass relative to the canvas's drawing buffer, in {@link SKY_SCALE_RANGE}. */
  readonly skyScale: number
  /** Cloud march iterations: an integer in {@link CLOUD_STEPS_RANGE}. */
  readonly cloudSteps: number
  /** One message per option that was ignored or corrected; empty when every option was valid. */
  readonly warnings: readonly string[]
}

/**
 * Tells whether a value names a preset.
 *
 * @param value - Candidate value.
 * @returns True for `low`, `medium` or `high`.
 */
export function isGrasslandQualityName(value: unknown): value is GrasslandQualityName {
  return GRASSLAND_QUALITY_NAMES.includes(value as GrasslandQualityName)
}

/**
 * Reads a numeric override. Absent options give `fallback`; values that are not finite numbers give
 * `fallback` with a warning; finite values outside the range are clamped (and rounded when `integer`)
 * with a warning.
 *
 * @param params - URL query parameters.
 * @param name - Option name.
 * @param fallback - Value from the preset.
 * @param range - Accepted range.
 * @param integer - Whether the value must be an integer.
 * @param warnings - Receives a message when the value is corrected.
 * @returns The value to use.
 */
function readNumber(
  params: URLSearchParams,
  name: string,
  fallback: number,
  range: readonly [number, number],
  integer: boolean,
  warnings: string[],
): number {
  const raw = params.get(name)
  if (raw === null) return fallback
  const value = raw.trim() === '' ? Number.NaN : Number(raw)
  if (!Number.isFinite(value)) {
    warnings.push(`Ignored ${name}=${JSON.stringify(raw.slice(0, 24))}: not a finite number. Using ${fallback}.`)
    return fallback
  }
  const fixed = Math.min(Math.max(integer ? Math.round(value) : value, range[0]), range[1])
  if (fixed !== value) warnings.push(`${name}=${JSON.stringify(raw.slice(0, 24))} is outside ${range[0]} to ${range[1]}${integer ? ' or not whole' : ''}. Using ${fixed}.`)
  return fixed
}

/**
 * Parses `?quality` and the single value overrides `?grass`, `?sky` and `?steps`.
 *
 * @param search - The query string (`location.search`) or its parsed parameters.
 * @param pixelRatio - Pixel ratio of the renderer (device pixels per CSS pixel), which converts the
 *   preset's sky pixels per CSS pixel into a scale of the drawing buffer.
 * @returns The validated settings and a warning for each corrected option.
 */
export function parseGrasslandSettings(search: string | URLSearchParams, pixelRatio: number): GrasslandSettings {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search
  const warnings: string[] = []
  const raw = params.get('quality')
  let quality = DEFAULT_GRASSLAND_QUALITY
  if (isGrasslandQualityName(raw)) quality = raw
  else if (raw !== null) {
    warnings.push(`Ignored quality=${JSON.stringify(raw.slice(0, 24))}: expected ${GRASSLAND_QUALITY_NAMES.join(', ')}. Using ${quality}.`)
  }
  const preset = GRASSLAND_QUALITY[quality]
  const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? pixelRatio : 1
  const presetSky = Math.min(Math.max(preset.skyPerCssPixel / ratio, SKY_SCALE_RANGE[0]), SKY_SCALE_RANGE[1])
  return {
    quality,
    grassDensity: readNumber(params, 'grass', preset.grassDensity, GRASS_DENSITY_RANGE, false, warnings),
    skyScale: readNumber(params, 'sky', presetSky, SKY_SCALE_RANGE, false, warnings),
    cloudSteps: readNumber(params, 'steps', preset.cloudSteps, CLOUD_STEPS_RANGE, true, warnings),
    warnings,
  }
}

/**
 * Changes the number of grass blades per square metre while each level keeps the area it covers:
 * the cell spacing shrinks by `√density`, the grid gains the same factor (kept even, so the grid stays
 * centred) and the blades get narrower by it, so the meadow looks about as full at any density.
 *
 * @param levels - Levels at density 1.
 * @param density - Positive density relative to `levels`.
 * @returns New levels.
 * @throws RangeError when `density` is not a positive finite number.
 */
export function scaleGrassLevels(levels: readonly GrassLevel[], density: number): GrassLevel[] {
  if (!Number.isFinite(density) || density <= 0) throw new RangeError(`density must be a positive number, got ${density}`)
  const f = Math.sqrt(density)
  return levels.map((level) => {
    const grid = 2 * Math.max(1, Math.round((level.grid * f) / 2))
    // The covered width, cell × grid, stays the same after rounding the grid.
    const cell = (level.cell * level.grid) / grid
    return { ...level, cell, grid, widthScale: level.widthScale * (cell / level.cell) }
  })
}

/**
 * Number of grass blades drawn by a set of levels.
 *
 * @param levels - Levels.
 * @returns The instance count of all levels together.
 */
export function bladeCount(levels: readonly GrassLevel[]): number {
  return levels.reduce((sum, level) => sum + level.grid * level.grid, 0)
}
