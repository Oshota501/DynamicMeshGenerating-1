/**
 * Parsing helpers for the URL options of the examples. Free of the DOM so they can be unit tested.
 *
 * @packageDocumentation
 */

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
export function numberOption(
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
