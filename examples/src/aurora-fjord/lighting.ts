/**
 * Light directions, colours and shared uniforms of the aurora fjord. Every surface shader of the
 * example lights itself from these values, so the moon, the night sky and the aurora agree between
 * the mountains, the shore, the boulders and the cabins.
 *
 * @packageDocumentation
 */
import { Vector3 } from 'three/webgpu'
import { uniform, vec3 } from 'three/tsl'
import type { TslNode } from '../grassland/tsl.js'

/** Unit direction toward the moon: low in the east, to the viewer's right. */
export const MOON = new Vector3(0.88, 0.42, 0.22).normalize()

/** Unit direction toward the brightest part of the aurora, high in the northern sky. */
export const AURORA_DIRECTION = new Vector3(0.12, 0.72, -0.68).normalize()

/** Moonlight radiance reaching the ground, in linear scene units. */
export const MOON_LIGHT: TslNode = vec3(0.3, 0.37, 0.53)

/** Light from the dark blue night sky, applied to upward facing surfaces. */
export const SKY_LIGHT: TslNode = vec3(0.016, 0.03, 0.062)

/** Green fill light from the aurora on surfaces that face the northern sky. */
export const AURORA_LIGHT: TslNode = vec3(0.01, 0.05, 0.028)

/** Colour of the moonlit haze that veils distant slopes. */
export const HAZE: TslNode = vec3(0.026, 0.043, 0.07)

/**
 * Set to 1 while the mirrored camera draws the reflection, 0 otherwise. Solid surfaces discard
 * their fragments below the water line while it is 1, so submerged rock never appears in the
 * reflection.
 */
export const mirrorPass: TslNode = uniform(0)

/** Seconds since the start of the animation, shared by every animated shader. */
export const clock: TslNode = uniform(0)

/** Overall brightness of the aurora (the `?aurora` URL option). */
export const auroraStrength: TslNode = uniform(1)

/**
 * Normalises a 2D direction, for the `direction` of a wave, which must have unit length.
 *
 * @param x - First component.
 * @param y - Second component.
 * @returns The unit vector.
 */
export function unit(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y)
  return [x / l, y / l]
}
