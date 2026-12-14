/**
 * Shared shading of snow-covered terrain lit by the moon, the night sky and the aurora. The
 * mountains, the shore and the boulders use it with their own light bakes and detail scales.
 *
 * @packageDocumentation
 */
import { DataTexture, LinearFilter, RGBAFormat, UnsignedByteType, type Vector3 } from 'three/webgpu'
import {
  Discard, Fn, If, acos, cameraPosition, dot, exp, length, max, mix, normalWorld, positionWorld,
  smoothstep, texture, vec2, vec3,
} from 'three/tsl'
import type { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { fbm2, hash33, valueNoise2, type TslNode } from '../grassland/tsl.js'
import type { LightBake } from './bake.js'
import { AURORA_DIRECTION, AURORA_LIGHT, HAZE, MOON, MOON_LIGHT, SKY_LIGHT, clock, mirrorPass } from './lighting.js'
import { pixelAngle } from './sky.js'

/**
 * Uploads a light bake as a filtered texture.
 *
 * @param bake - Result of `bakeLight()`.
 * @returns The texture; its UV is `(world.xz - origin) / extent`.
 */
export function bakeTexture(bake: LightBake): DataTexture {
  const map = new DataTexture(bake.data, bake.width, bake.height, RGBAFormat, UnsignedByteType)
  map.magFilter = LinearFilter
  map.minFilter = LinearFilter
  map.needsUpdate = true
  return map
}

/** Appearance parameters of a snowy terrain. */
export interface SnowOptions {
  /** Baked moon visibility, sky visibility and curvature. */
  readonly bake: LightBake
  /** Texture made from {@link SnowOptions.bake} with {@link bakeTexture}. */
  readonly map: DataTexture
  /** World size of the largest snow and rock patterns, in metres. */
  readonly scale: number
  /** Slope angle, as a fraction of 90°, above which rock shows through. */
  readonly steepness: number
  /** How strongly hollows hold snow and crests shed it. */
  readonly hollows: number
  /**
   * The height field mesh being shaded. Its height function, read with `sampleHeight()` around each
   * pixel, gives the curvature that separates snowy hollows from bare crests. Without it the
   * baked curvature is used.
   */
  readonly surface?: DynamicMeshGenerator
  /** Distance in metres over which `surface` curvature is measured. */
  readonly crest?: number
  /** Whether to sprinkle sparkling ice crystals on near snow. */
  readonly glitter: boolean
  /** World size in metres of the coarser of two bump layers that roughen the normals. */
  readonly bump: number
  /** Height in metres of the bumps relative to their size: their typical slope. */
  readonly bumpSlope: number
  /** Lit windows whose warm light falls on the snow within a few metres. */
  readonly lamps?: readonly Vector3[]
  /** Height above the water up to which rock stays wet and bare, in metres. */
  readonly tideline?: number
  /** Whether the wind has carved ripples (sastrugi) into the snow. */
  readonly ripples?: boolean
  /** Half width of the slope range over which snow gives way to rock. */
  readonly softness?: number
}

/** Colour of lamplight from the cabin windows, in linear units at one metre. */
export const LAMPLIGHT: TslNode = vec3(1, 0.52, 0.18)

/** Unit vector toward the moon as a TSL constant. */
const moon: TslNode = vec3(MOON.x, MOON.y, MOON.z)
/** Unit vector toward the aurora as a TSL constant. */
const aurora: TslNode = vec3(AURORA_DIRECTION.x, AURORA_DIRECTION.y, AURORA_DIRECTION.z)

/**
 * Moonlit snow shading with exposed dark rock on steep faces and crests, aerial haze and a low
 * mist over the water. Discards fragments under the water while the reflection is drawn.
 *
 * @param options - Bake and appearance.
 * @returns A colour node for an unlit node material.
 */
export function snowColor(options: SnowOptions): TslNode {
  const { bake, map, scale, steepness, hollows, glitter, bump, bumpSlope, lamps = [], surface, crest = 1, tideline = 1.1, ripples = false, softness = 0.06 } = options
  return Fn(() => {
    const p = positionWorld.toVar()
    If(mirrorPass.greaterThan(0.5).and(p.y.lessThan(-0.05)), () => {
      Discard()
    })
    const smooth = normalWorld.normalize().toVar()
    const baked = texture(map, p.xz.sub(vec2(bake.origin[0], bake.origin[1])).div(vec2(bake.extent[0], bake.extent[1]))).toVar()
    const distance = length(p.sub(cameraPosition)).toVar()
    // Roughen the interpolated mesh normal with two layers of noise bumps, by finite differences.
    // Each layer fades out before its bumps shrink below a few pixels.
    const tilt = vec2(0).toVar()
    for (const [size, weight] of [[bump, 1], [bump * 0.27, 0.6]] as const) {
      const e = size * 0.3
      const q = p.xz.div(size)
      const f0 = fbm2(q)
      const fx = fbm2(q.add(vec2(e / size, 0)))
      const fz = fbm2(q.add(vec2(0, e / size)))
      const fade = smoothstep(size * 1.2, size * 0.35, distance.mul(pixelAngle).mul(4))
      tilt.addAssign(vec2(fx.sub(f0), fz.sub(f0)).div(e).mul(size * bumpSlope * weight).mul(fade))
    }
    if (ripples) {
      // Sastrugi: wind-carved ridges across the prevailing wind, bent and broken up by noise.
      const wind = vec2(0.8, 0.6)
      const bend = fbm2(p.xz.mul(0.18)).mul(9)
      const phase = dot(p.xz, wind).mul(3.1).add(bend)
      const strength = smoothstep(0.35, 0.7, fbm2(p.xz.mul(0.35).add(3.3))).mul(smoothstep(25, 4, distance))
      tilt.addAssign(wind.mul(phase.sin().pow(3).mul(0.1).mul(strength)))
    }
    const n = smooth.sub(vec3(tilt.x, 0, tilt.y)).normalize().toVar()

    const broad = fbm2(p.xz.div(scale)).sub(0.5).toVar()
    const medium = fbm2(p.xz.div(scale * 0.23)).sub(0.5).toVar()
    // Streaks that follow the fall line: noise stretched down the slope, squeezed across it.
    const downhill = n.xz.div(max(length(n.xz), 0.001)).toVar()
    const across = dot(p.xz, vec2(downhill.y.negate(), downhill.x))
    const streaks = valueNoise2(vec2(across.div(scale * 0.045), p.y.div(scale * 0.4))).mul(0.7)
      .add(valueNoise2(vec2(across.div(scale * 0.016), p.y.div(scale * 0.25)).add(5.1)).mul(0.3)).sub(0.5)
    // Slope angle from the smooth mesh normal: 0 flat, 1 vertical.
    const slope = acos(smooth.y.clamp(0, 1)).div(Math.PI / 2).toVar()
    // Curvature, positive in hollows: a discrete Laplacian of the mesh's own height function.
    let curvature: TslNode = baked.b.sub(0.5).mul(2)
    if (surface) {
      const u = p.x.sub(surface.position.x).toVar()
      const v = p.z.sub(surface.position.z).toVar()
      const h = (du: number, dv: number) => surface.sampleHeight(u.add(du), v.add(dv)).height
      const laplacian = h(crest, 0).add(h(-crest, 0)).add(h(0, crest)).add(h(0, -crest)).sub(h(0, 0).mul(4))
      curvature = laplacian.div(crest).clamp(-1, 1)
    }
    // Rock on steep faces, on crests and along streaks; snow in hollows and on gentler ground.
    const cover = slope.sub(curvature.mul(hollows)).add(streaks.mul(slope.add(0.1)).mul(0.2)).add(medium.mul(0.02))
    // A wide transition: steep faces hold a thin, broken cover that reads as grey from afar.
    const snow = smoothstep(steepness + softness, steepness - softness, cover).toVar()
    // Wet, icy rock near the water line.
    snow.mulAssign(smoothstep(tideline * 0.15, tideline, p.y.add(medium.mul(0.8))))

    const rock = vec3(0.04, 0.039, 0.043).mul(streaks.add(1))
    const white = vec3(0.74, 0.79, 0.86).mul(broad.mul(0.1).add(medium.mul(0.08)).add(1))
    const albedo = mix(rock, white, snow)

    const lambert = max(dot(n, moon), 0).toVar()
    const moonlight = MOON_LIGHT.mul(lambert).mul(baked.r)
    const skylight = SKY_LIGHT.mul(n.y.mul(0.5).add(0.5)).mul(baked.g)
    const fill = AURORA_LIGHT.mul(max(dot(n, aurora), 0).mul(0.7).add(0.3)).mul(baked.g)
    const light = moonlight.add(skylight).add(fill).toVar()
    for (const lamp of lamps) {
      const toLamp = vec3(lamp.x, lamp.y, lamp.z).sub(p).toVar()
      const d2 = dot(toLamp, toLamp)
      const facing = max(dot(n, toLamp.normalize()), 0).mul(0.7).add(0.3)
      light.addAssign(LAMPLIGHT.mul(facing.div(d2.add(1.5))).mul(0.55))
    }
    const color = albedo.mul(light).toVar()

    if (glitter) {
      // Ice crystals catch the moon at random: one candidate per 6 cm cell, visible up close.
      const cell = p.mul(16).floor()
      const sparkle = hash33(cell).x
      const toEye = cameraPosition.sub(p).normalize()
      const mirror = max(dot(toEye.add(moon).normalize(), n), 0)
      const flash = smoothstep(0.996, 1, sparkle).mul(smoothstep(0.6, 0.95, mirror)).mul(snow).mul(baked.r)
      color.addAssign(vec3(0.7, 0.8, 1).mul(flash.mul(smoothstep(60, 8, distance)).mul(6)))
    }

    // Aerial perspective, then a cold mist that hangs just above the fjord in the distance.
    const haze = exp(distance.div(-17000)).oneMinus()
    color.assign(mix(color, HAZE, haze))
    const drift = fbm2(p.xz.mul(0.0007).add(vec2(clock.mul(0.004), 0))).mul(0.8).add(0.4)
    const mist = exp(max(p.y, 0).div(-60)).mul(smoothstep(900, 3200, distance)).mul(0.4).mul(drift)
    color.assign(mix(color, HAZE.mul(1.5), mist.min(0.85)))
    return color
  })()
}
