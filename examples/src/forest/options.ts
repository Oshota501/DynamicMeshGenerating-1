/**
 * URL options of the forest example: `?trees`, `?lod`, `?shadows`, `?shadowmap` and `?wind`.
 * Parsing is free of the DOM so it can be unit tested; every value it returns is finite and in range.
 *
 * @packageDocumentation
 */

/** Validated settings of the forest example. */
export interface ForestSettings {
  /** Number of trees, an integer in {@link TREE_RANGE}. */
  readonly trees: number
  /** Distance in metres where trees switch from the detailed to the simple model, in {@link LOD_RANGE}. */
  readonly lodDistance: number
  /** Whether the sun casts shadows. */
  readonly shadows: boolean
  /** Shadow map size in texels per side: 1024, 2048 or 4096. */
  readonly shadowMapSize: number
  /** Wind strength relative to the default breeze, in {@link WIND_RANGE}. */
  readonly wind: number
  /** One message per option that was ignored or corrected; empty when every option was valid. */
  readonly warnings: readonly string[]
}

/** Default settings. */
export const DEFAULT_FOREST: Omit<ForestSettings, 'warnings'> = Object.freeze({
  trees: 12000,
  lodDistance: 60,
  shadows: true,
  shadowMapSize: 2048,
  wind: 1,
})

/** Accepted range of `?trees`. */
export const TREE_RANGE: readonly [min: number, max: number] = [1, 200000]
/** Accepted range of `?lod`, in metres. */
export const LOD_RANGE: readonly [min: number, max: number] = [5, 500]
/** Accepted range of `?wind`. */
export const WIND_RANGE: readonly [min: number, max: number] = [0, 4]
/** Accepted values of `?shadowmap`. */
export const SHADOW_MAP_SIZES: readonly number[] = [1024, 2048, 4096]

/**
 * Parses a number option and clamps it into a range.
 *
 * @param params - URL parameters.
 * @param name - Parameter name.
 * @param fallback - Value when the parameter is absent or invalid.
 * @param range - Accepted range.
 * @param integer - Whether to round to an integer.
 * @param warnings - Collects messages.
 * @returns The value.
 */
function numberOption(
  params: URLSearchParams,
  name: string,
  fallback: number,
  range: readonly [number, number],
  integer: boolean,
  warnings: string[],
): number {
  const raw = params.get(name)
  if (raw === null) return fallback
  const value = Number(raw)
  if (raw.trim() === '' || !Number.isFinite(value)) {
    warnings.push(`?${name}=${raw} is not a number; using ${fallback}`)
    return fallback
  }
  const rounded = integer ? Math.round(value) : value
  const clamped = Math.min(range[1], Math.max(range[0], rounded))
  if (clamped !== value) warnings.push(`?${name}=${raw} is outside ${range[0]}–${range[1]}${integer ? ' or not an integer' : ''}; using ${clamped}`)
  return clamped
}

/**
 * Reads the forest settings from URL parameters.
 *
 * @param search - `location.search` or any query string.
 * @returns Validated settings and warnings for ignored values.
 */
export function parseForestSettings(search: string): ForestSettings {
  const params = new URLSearchParams(search)
  const warnings: string[] = []
  const trees = numberOption(params, 'trees', DEFAULT_FOREST.trees, TREE_RANGE, true, warnings)
  const lodDistance = numberOption(params, 'lod', DEFAULT_FOREST.lodDistance, LOD_RANGE, false, warnings)
  const wind = numberOption(params, 'wind', DEFAULT_FOREST.wind, WIND_RANGE, false, warnings)
  let shadows = DEFAULT_FOREST.shadows
  const rawShadows = params.get('shadows')
  if (rawShadows !== null) {
    if (rawShadows === '0' || rawShadows === 'false' || rawShadows === 'off') shadows = false
    else if (rawShadows === '1' || rawShadows === 'true' || rawShadows === 'on' || rawShadows === '') shadows = true
    else warnings.push(`?shadows=${rawShadows} must be 0 or 1; using ${shadows ? 1 : 0}`)
  }
  let shadowMapSize = DEFAULT_FOREST.shadowMapSize
  const rawMap = params.get('shadowmap')
  if (rawMap !== null) {
    const size = Number(rawMap)
    if (SHADOW_MAP_SIZES.includes(size)) shadowMapSize = size
    else warnings.push(`?shadowmap=${rawMap} must be one of ${SHADOW_MAP_SIZES.join(', ')}; using ${shadowMapSize}`)
  }
  return { trees, lodDistance, shadows, shadowMapSize, wind, warnings }
}
