/**
 * URL options of the aurora fjord: `?aurora`, `?bloom` and `?exposure` (`?t` is shared by every
 * example). Parsing is free of the DOM so it can be unit tested; every value it returns is finite
 * and in range.
 *
 * @packageDocumentation
 */
import { numberOption } from '../url-options.js'

/** Validated settings of the aurora fjord. */
export interface AuroraSettings {
  /** Brightness of the aurora relative to the default display, in {@link AURORA_RANGE}. */
  readonly aurora: number
  /** Strength of the bloom relative to the default, in {@link BLOOM_RANGE}. `0` turns it off. */
  readonly bloom: number
  /** Exposure before tone mapping, in {@link EXPOSURE_RANGE}. */
  readonly exposure: number
  /** One message per option that was ignored or corrected; empty when every option was valid. */
  readonly warnings: readonly string[]
}

/** Default settings. */
export const DEFAULT_AURORA: Omit<AuroraSettings, 'warnings'> = Object.freeze({ aurora: 1, bloom: 1, exposure: 0.85 })

/** Accepted range of `?aurora`. */
export const AURORA_RANGE: readonly [min: number, max: number] = [0, 3]
/** Accepted range of `?bloom`. */
export const BLOOM_RANGE: readonly [min: number, max: number] = [0, 2]
/** Accepted range of `?exposure`. */
export const EXPOSURE_RANGE: readonly [min: number, max: number] = [0.25, 4]

/**
 * Reads the settings from URL parameters.
 *
 * @param search - `location.search` or any query string.
 * @returns Validated settings and warnings for ignored values.
 */
export function parseAuroraSettings(search: string): AuroraSettings {
  const params = new URLSearchParams(search)
  const warnings: string[] = []
  const aurora = numberOption(params, 'aurora', DEFAULT_AURORA.aurora, AURORA_RANGE, false, warnings)
  const bloom = numberOption(params, 'bloom', DEFAULT_AURORA.bloom, BLOOM_RANGE, false, warnings)
  const exposure = numberOption(params, 'exposure', DEFAULT_AURORA.exposure, EXPOSURE_RANGE, false, warnings)
  return { aurora, bloom, exposure, warnings }
}
