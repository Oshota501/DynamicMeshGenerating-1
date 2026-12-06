/**
 * URL options of the black hole example. Parsing is kept free of the DOM so it can be unit tested:
 * every value that reaches the camera or the shader generator is a finite number in a known range.
 * Invalid values fall back to their defaults, finite values outside a range are clamped, and each
 * correction adds a human readable warning for the page to show.
 *
 * @packageDocumentation
 */

/** Default camera elevation above the disk plane, in degrees. */
export const DEFAULT_ELEVATION_DEG = 8

/** Largest accepted elevation magnitude, in degrees. The camera never sits exactly on a pole, where its view direction would be parallel to its up vector. */
export const MAX_ELEVATION_DEG = 89

/** Default camera distance from the hole, in `r_s`. */
export const DEFAULT_DISTANCE = 28

/** Closest camera distance, in `r_s`: well outside the photon sphere, and the orbit controls' `minDistance`. */
export const MIN_DISTANCE = 6

/** Farthest camera distance, in `r_s`: the orbit controls' `maxDistance`. */
export const MAX_DISTANCE = 80

/** Smallest supported number of sub-pixel rays per axis. */
export const MIN_SAMPLES_PER_AXIS = 1

/** Largest supported number of sub-pixel rays per axis. The shader unrolls `n × n` rays, so larger values are refused. */
export const MAX_SAMPLES_PER_AXIS = 2

/** A supported number of sub-pixel rays per axis: each pixel averages `n × n` rays. */
export type SamplesPerAxis = 1 | 2

/** Name of a quality preset of the black hole example. */
export type BlackHoleQuality = 'low' | 'medium' | 'high'

/** Preset names in order of increasing cost, as shown in the page's selector. */
export const BLACK_HOLE_QUALITY_NAMES: readonly BlackHoleQuality[] = ['low', 'medium', 'high']

/** Preset used when `?quality` is absent or invalid: the example's behaviour before presets existed. */
export const DEFAULT_BLACK_HOLE_QUALITY: BlackHoleQuality = 'medium'

/**
 * Rays traced per CSS pixel by each preset: `pixelRatio² × samplesPerAxis²`. The presets choose the
 * renderer's pixel ratio and `ss` so that the count is the same on standard and on 2× screens.
 */
export const RAYS_PER_CSS_PIXEL: Readonly<Record<BlackHoleQuality, number>> = { low: 1, medium: 4, high: 16 }

/**
 * Tells whether a value names a quality preset.
 *
 * @param value - Candidate value.
 * @returns True for `low`, `medium` or `high`.
 */
export function isBlackHoleQuality(value: unknown): value is BlackHoleQuality {
  return BLACK_HOLE_QUALITY_NAMES.includes(value as BlackHoleQuality)
}

/**
 * Renderer pixel ratio of a preset: `low` draws one pixel per CSS pixel, `medium` uses the screen's
 * density (at most 2, as the other examples), and `high` always draws 2 × 2 pixels per CSS pixel,
 * which the browser averages when it shows the canvas.
 *
 * @param quality - Preset.
 * @param devicePixelRatio - `window.devicePixelRatio` of the page.
 * @returns Pixel ratio for `renderer.setPixelRatio()`.
 */
export function qualityPixelRatio(quality: BlackHoleQuality, devicePixelRatio: number): number {
  if (quality === 'low') return 1
  if (quality === 'high') return 2
  return Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? Math.min(devicePixelRatio, 2) : 1
}

/**
 * Sub-pixel rays per axis of a preset when `?ss` is not given: `low` traces one ray per pixel,
 * `medium` keeps the screen dependent default ({@link defaultSamplesPerAxis}), `high` traces 2 × 2.
 *
 * @param quality - Preset.
 * @param devicePixelRatio - `window.devicePixelRatio` of the page.
 * @returns The sub-pixel rays per axis.
 */
export function qualitySamplesPerAxis(quality: BlackHoleQuality, devicePixelRatio: number): SamplesPerAxis {
  if (quality === 'low') return 1
  if (quality === 'high') return 2
  return defaultSamplesPerAxis(devicePixelRatio)
}

/** Validated URL options of the black hole example. */
export interface BlackHoleOptions {
  /** Quality preset (`?quality`), which selects {@link pixelRatio} and the default of {@link samplesPerAxis}. */
  readonly quality: BlackHoleQuality
  /** Renderer pixel ratio: drawn pixels per CSS pixel along each axis. */
  readonly pixelRatio: number
  /** Camera elevation above the disk plane, in degrees, in `[-MAX_ELEVATION_DEG, MAX_ELEVATION_DEG]`. */
  readonly elevationDeg: number
  /** Camera distance from the hole, in `r_s`, in `[MIN_DISTANCE, MAX_DISTANCE]`. */
  readonly distance: number
  /** Sub-pixel rays per axis for the ray tracer: `?ss` when given and valid, otherwise the preset's value. */
  readonly samplesPerAxis: SamplesPerAxis
  /** True to show the reference grid instead of stars (`?sky=grid`). */
  readonly grid: boolean
  /** False to turn off the Doppler shift of the orbiting gas (`?doppler=0`). */
  readonly doppler: boolean
  /** One message per option that was ignored or corrected; empty when every option was valid. */
  readonly warnings: readonly string[]
}

/** Range and default of a numeric URL option. */
interface NumberOptionSpec {
  /** Value used when the option is absent or is not a finite number. */
  readonly fallback: number
  /** Smallest accepted value; smaller finite values are clamped to it. */
  readonly min: number
  /** Largest accepted value; larger finite values are clamped to it. */
  readonly max: number
  /** Unit shown after values in warnings, for example `°`. */
  readonly unit: string
}

/** Longest option value quoted verbatim in a warning; longer values are shortened. */
const MAX_QUOTED_LENGTH = 24

/**
 * Quotes an option value for a warning, shortening very long values.
 *
 * @param raw - Value as written in the URL.
 * @returns The quoted value, for example `"abc"`.
 */
function quote(raw: string): string {
  const shown = raw.length > MAX_QUOTED_LENGTH ? `${raw.slice(0, MAX_QUOTED_LENGTH)}…` : raw
  return JSON.stringify(shown)
}

/**
 * Converts an option value to a number. Unlike `Number()`, an empty or blank value is not 0.
 *
 * @param raw - Value as written in the URL.
 * @returns The number, or `NaN` when the value is not numeric.
 */
function toNumber(raw: string): number {
  return raw.trim() === '' ? Number.NaN : Number(raw)
}

/**
 * Reads a numeric option. Absent options give the fallback silently; values that are not finite
 * numbers give the fallback with a warning; finite values outside the range are clamped with a warning.
 *
 * @param params - URL query parameters.
 * @param name - Option name.
 * @param spec - Accepted range and default.
 * @param warnings - Receives a message when the value is corrected.
 * @returns A finite number in `[spec.min, spec.max]`.
 */
function parseNumberOption(params: URLSearchParams, name: string, spec: NumberOptionSpec, warnings: string[]): number {
  const raw = params.get(name)
  if (raw === null) return spec.fallback
  const value = toNumber(raw)
  if (!Number.isFinite(value)) {
    warnings.push(`Ignored ${name}=${quote(raw)}: not a finite number. Using the default ${spec.fallback}${spec.unit}.`)
    return spec.fallback
  }
  const clamped = Math.min(Math.max(value, spec.min), spec.max)
  if (clamped !== value) {
    warnings.push(`${name}=${quote(raw)} is outside ${spec.min}${spec.unit} to ${spec.max}${spec.unit}. Using ${clamped}${spec.unit}.`)
  }
  return clamped
}

/**
 * Tells whether a value is a supported number of sub-pixel rays per axis.
 *
 * @param value - Candidate value.
 * @returns True for an integer from {@link MIN_SAMPLES_PER_AXIS} to {@link MAX_SAMPLES_PER_AXIS}.
 */
export function isSamplesPerAxis(value: unknown): value is SamplesPerAxis {
  return Number.isInteger(value) && (value as number) >= MIN_SAMPLES_PER_AXIS && (value as number) <= MAX_SAMPLES_PER_AXIS
}

/**
 * Sub-pixel rays per axis used when `?ss` is absent or invalid. High density screens already
 * sample each CSS pixel several times, so they trace one ray per pixel; other screens trace 2 × 2.
 *
 * @param devicePixelRatio - `window.devicePixelRatio` of the page.
 * @returns 1 when the ratio is at least 2, otherwise 2.
 */
export function defaultSamplesPerAxis(devicePixelRatio: number): SamplesPerAxis {
  return devicePixelRatio >= 2 ? 1 : 2
}

/**
 * Reads `?ss`. Only the integers 1 and 2 are accepted; anything else gives the default with a warning.
 *
 * @param params - URL query parameters.
 * @param fallback - Value used when `ss` is absent or invalid (the quality preset's value).
 * @param warnings - Receives a message when the value is ignored.
 * @returns The sub-pixel rays per axis.
 */
function parseSamplesPerAxis(params: URLSearchParams, fallback: SamplesPerAxis, warnings: string[]): SamplesPerAxis {
  const raw = params.get('ss')
  if (raw === null) return fallback
  const value = toNumber(raw)
  if (isSamplesPerAxis(value)) return value
  warnings.push(`Ignored ss=${quote(raw)}: expected ${MIN_SAMPLES_PER_AXIS} or ${MAX_SAMPLES_PER_AXIS}. Using the default ${fallback}.`)
  return fallback
}

/**
 * Reads a switch that is on by default and turned off with `0`.
 *
 * @param params - URL query parameters.
 * @param name - Option name.
 * @param warnings - Receives a message when the value is neither `0` nor `1`.
 * @returns False for `0`, true otherwise.
 */
function parseOnOffOption(params: URLSearchParams, name: string, warnings: string[]): boolean {
  const raw = params.get(name)
  if (raw === null || raw === '1') return true
  if (raw === '0') return false
  warnings.push(`Ignored ${name}=${quote(raw)}: expected 0 or 1. Using the default 1.`)
  return true
}

/**
 * Reads `?sky`: `grid` shows the reference grid, no value shows the stars.
 *
 * @param params - URL query parameters.
 * @param warnings - Receives a message when the value is not `grid`.
 * @returns True for the reference grid.
 */
function parseGridOption(params: URLSearchParams, warnings: string[]): boolean {
  const raw = params.get('sky')
  if (raw === null) return false
  if (raw === 'grid') return true
  warnings.push(`Ignored sky=${quote(raw)}: expected grid. Showing the stars.`)
  return false
}

/**
 * Reads `?quality`: `low`, `medium` or `high`; anything else gives the default with a warning.
 *
 * @param params - URL query parameters.
 * @param warnings - Receives a message when the value is ignored.
 * @returns The preset.
 */
function parseQuality(params: URLSearchParams, warnings: string[]): BlackHoleQuality {
  const raw = params.get('quality')
  if (raw === null) return DEFAULT_BLACK_HOLE_QUALITY
  if (isBlackHoleQuality(raw)) return raw
  warnings.push(`Ignored quality=${quote(raw)}: expected ${BLACK_HOLE_QUALITY_NAMES.join(', ')}. Using ${DEFAULT_BLACK_HOLE_QUALITY}.`)
  return DEFAULT_BLACK_HOLE_QUALITY
}

/**
 * Parses and validates the URL options of the black hole example: `quality` (preset), `elevation`
 * (degrees above the disk), `distance` (in `r_s`), `ss` (sub-pixel rays per axis, overriding the
 * preset), `sky=grid` and `doppler=0`. Options that are absent take their defaults; invalid ones take
 * their defaults with a warning.
 *
 * @param search - The query string (`location.search`, with or without the leading `?`) or its parsed parameters.
 * @param devicePixelRatio - `window.devicePixelRatio`, which selects the pixel ratio and the default of `ss`.
 * @returns The validated options and a warning for each corrected option.
 */
export function parseBlackHoleOptions(search: string | URLSearchParams, devicePixelRatio: number): BlackHoleOptions {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search
  const warnings: string[] = []
  const elevationDeg = parseNumberOption(
    params,
    'elevation',
    { fallback: DEFAULT_ELEVATION_DEG, min: -MAX_ELEVATION_DEG, max: MAX_ELEVATION_DEG, unit: '°' },
    warnings,
  )
  const distance = parseNumberOption(
    params,
    'distance',
    { fallback: DEFAULT_DISTANCE, min: MIN_DISTANCE, max: MAX_DISTANCE, unit: ' r_s' },
    warnings,
  )
  const quality = parseQuality(params, warnings)
  const pixelRatio = qualityPixelRatio(quality, devicePixelRatio)
  const samplesPerAxis = parseSamplesPerAxis(params, qualitySamplesPerAxis(quality, devicePixelRatio), warnings)
  const grid = parseGridOption(params, warnings)
  const doppler = parseOnOffOption(params, 'doppler', warnings)
  return { quality, pixelRatio, elevationDeg, distance, samplesPerAxis, grid, doppler, warnings }
}
