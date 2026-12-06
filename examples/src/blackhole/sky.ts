/**
 * The distant background seen through the bent light: stars and a galactic band, or a reference grid.
 * Only the direction a ray finally leaves in matters, so the sky is a function of a unit vector.
 *
 * @packageDocumentation
 */

import * as TSL from 'three/tsl'
import { blackbodyColor, hash3, type TslNode } from './shading.js'

/** TSL builders, untyped (see {@link TslNode}). */
const { Fn, If, abs, asin, atan, clamp, cos, exp, floor, float, fract, length, max, min, mix, mx_fractal_noise_float, normalize, pow, select, smoothstep, vec3 } =
  TSL as TslNode

/** Unit normal of the galactic plane. The band passes behind the hole, tilted 30° from the disk. */
const GALAXY_NORMAL = [0.5, Math.sqrt(3) / 2, 0] as const

/** Direction of the galactic centre: on the band, 20° to the side of the direction behind the hole. */
const GALAXY_CORE = [0.296, -0.171, -0.94] as const

/** Angular radius of a star image (Gaussian sigma) in radians, about 0.7 pixels at the default view. */
const STAR_SIGMA = 0.0008

/**
 * One layer of stars: at most one star per cell of a lattice wrapped around the sky.
 *
 * @param dir - TSL vec3 unit direction.
 * @param scale - Lattice cells per radian (roughly).
 * @param density - Probability that a cell holds a star.
 * @param brightness - Peak intensity of the brightest stars.
 * @param seed - Offset that decorrelates layers.
 * @returns TSL vec3 radiance.
 */
function starLayer(dir: TslNode, scale: number, density: number, brightness: number, seed: number): TslNode {
  const p = dir.mul(scale)
  const cell = floor(p)
  const jitter = hash3(cell.add(4096 + seed))
  const traits = hash3(cell.add(8192 + seed))
  const star = normalize(cell.add(jitter.mul(0.6).add(0.2))).mul(scale)
  // Keep the star only if it projects into this cell, so no neighbour has to be checked.
  const inCell = length(floor(star).sub(cell)).lessThan(0.5)
  const present = traits.x.lessThan(density).and(inCell)
  const sigma = STAR_SIGMA * scale
  const d2 = p.sub(star).dot(p.sub(star))
  const intensity = exp(d2.div(-2 * sigma * sigma)).mul(pow(traits.y, 10).mul(brightness).add(brightness * 0.015))
  const kelvin = mix(float(3000), float(12000), pow(traits.z, 1.7))
  return select(present, blackbodyColor(kelvin).mul(intensity), vec3(0))
}

/**
 * Radiance of the star field and galactic band in a direction.
 *
 * @param dir - TSL vec3 unit direction.
 * @returns TSL vec3 linear radiance.
 */
const starField: (dir: TslNode) => TslNode = Fn(([dir]: TslNode[]) => {
  const height = dir.dot(vec3(...GALAXY_NORMAL))
  const band = exp(height.mul(height).div(-2 * 0.17 * 0.17))
  const coarse = mx_fractal_noise_float(dir.mul(2.2), 5, 2.0, 0.5).toVar()
  const fine = mx_fractal_noise_float(dir.mul(9).add(vec3(3.1, 1.7, 5.3)), 4, 2.0, 0.55).toVar()
  const glow = band.mul(smoothstep(-0.45, 0.55, coarse.add(fine.mul(0.35)))).mul(coarse.mul(0.5).add(0.75))
  const lane = smoothstep(0.0, 0.35, fine.add(coarse.mul(0.4))).mul(exp(height.mul(height).div(-2 * 0.045 * 0.045)))
  const toCore = dir.sub(vec3(...GALAXY_CORE))
  const bulge = exp(toCore.dot(toCore).div(-0.06))
  const tint = mix(vec3(0.55, 0.62, 0.9), vec3(1.0, 0.78, 0.55), clamp(coarse.add(0.5).add(bulge), 0, 1))
  const galaxy = tint.mul(glow.mul(0.018).add(bulge.mul(0.03))).mul(float(1).sub(lane.mul(0.75)))
  const stars = starLayer(dir, 60, 0.25, 2.2, 0).add(starLayer(dir, 170, 0.35, 0.6, 977))
  return galaxy.add(stars)
})

/**
 * A latitude-longitude chequerboard with lines every 10°. Straight lines and regular tiles make
 * the lensing distortion easy to judge.
 *
 * @param dir - TSL vec3 unit direction.
 * @returns TSL vec3 linear radiance.
 */
const referenceGrid: (dir: TslNode) => TslNode = Fn(([dir]: TslNode[]) => {
  const step = Math.PI / 18
  const lon = atan(dir.x, dir.z.negate())
  const lat = asin(clamp(dir.y, -1, 1))
  const toMeridian = abs(fract(lon.div(step).add(0.5)).sub(0.5)).mul(step).mul(cos(lat))
  const toParallel = abs(fract(lat.div(step).add(0.5)).sub(0.5)).mul(step)
  const line = smoothstep(0.0028, 0.0008, min(toMeridian, toParallel))
  const tile = fract(floor(lon.div(step)).add(floor(lat.div(step))).mul(0.5)).mul(2)
  const base = mix(vec3(0.02, 0.035, 0.07), vec3(0.06, 0.035, 0.02), tile)
  return max(base, vec3(line.mul(0.35)))
})

/**
 * Background radiance for an escaping ray.
 *
 * @param dir - TSL vec3 unit direction the ray leaves in.
 * @param useGrid - TSL bool, true for the reference grid instead of stars.
 * @returns TSL vec3 linear radiance.
 */
export const skyRadiance: (dir: TslNode, useGrid: TslNode) => TslNode = Fn(([dir, useGrid]: TslNode[]) => {
  const radiance = vec3(0).toVar()
  If(useGrid, () => {
    radiance.assign(referenceGrid(dir))
  }).Else(() => {
    radiance.assign(starField(dir))
  })
  return radiance
})
