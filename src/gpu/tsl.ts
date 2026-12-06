/**
 * Small typing helpers shared by the TSL code generators.
 *
 * @packageDocumentation
 */

/**
 * A TSL node of any type. The generators build node graphs dynamically from data,
 * which the static TSL typings cannot follow, so nodes are handled untyped internally.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TslNode = any

/** Counter used to give generated WGSL functions unique names. */
let nameCounter = 0

/**
 * Returns a WGSL identifier that is unique within this JavaScript realm.
 *
 * @param prefix - Readable prefix for the identifier.
 * @returns A unique identifier such as `dmgHeight7`.
 */
export function uniqueName(prefix: string): string {
  nameCounter += 1
  return `${prefix}${nameCounter}`
}
