/**
 * URL options of the rain example: `?drops`, `?near` and `?wind`.
 * Parsing is free of the DOM so it can be unit tested; every value it returns is finite and in range.
 *
 * @packageDocumentation
 */

import { numberOption } from '../url-options.js'

/** Validated settings of the rain example. */
export interface RainSettings {
  /** Number of background raindrops (the scripted pairs come on top), an integer in {@link DROP_RANGE}. */
  readonly drops: number
  /** Distance from the camera where drops switch from spheres to thin streaks, in {@link NEAR_RANGE}. */
  readonly nearDistance: number
  /** Wind strength relative to the default breeze, in {@link RAIN_WIND_RANGE}. */
  readonly wind: number
  /** One message per option that was ignored or corrected; empty when every option was valid. */
  readonly warnings: readonly string[]
}

/** Default settings. */
export const DEFAULT_RAIN: Omit<RainSettings, 'warnings'> = Object.freeze({
  drops: 20000,
  nearDistance: 7,
  wind: 1,
})

/** Accepted range of `?drops`. */
export const DROP_RANGE: readonly [min: number, max: number] = [0, 200000]
/** Accepted range of `?near`, in scene units. */
export const NEAR_RANGE: readonly [min: number, max: number] = [2, 40]
/** Accepted range of `?wind`. */
export const RAIN_WIND_RANGE: readonly [min: number, max: number] = [0, 3]

/**
 * Reads the rain settings from URL parameters.
 *
 * @param search - `location.search` or any query string.
 * @returns Validated settings and warnings for ignored values.
 */
export function parseRainSettings(search: string): RainSettings {
  const params = new URLSearchParams(search)
  const warnings: string[] = []
  const drops = numberOption(params, 'drops', DEFAULT_RAIN.drops, DROP_RANGE, true, warnings)
  const nearDistance = numberOption(params, 'near', DEFAULT_RAIN.nearDistance, NEAR_RANGE, false, warnings)
  const wind = numberOption(params, 'wind', DEFAULT_RAIN.wind, RAIN_WIND_RANGE, false, warnings)
  return { drops, nearDistance, wind, warnings }
}
