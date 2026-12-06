/**
 * Lighting shared by the ground and the grass: sun and sky light, cloud shadows, aerial perspective
 * and the wind gust field that ripples across the meadow.
 *
 * @packageDocumentation
 */

import { Vector2 } from 'three/webgpu'
import { cameraPosition, exp, float, length, max, uniform, vec2, vec3 } from 'three/tsl'
import type { Atmosphere } from './atmosphere.js'
import type { CloudLayer } from './clouds.js'
import { fbm2, type TslNode } from './tsl.js'

/** Rayleigh plus Mie extinction near the ground, per metre, slightly hazier than a perfectly clear day. */
const GROUND_EXTINCTION = [1.1e-5, 1.9e-5, 3.6e-5] as const

/** Wind settings for the grass. */
export interface WindOptions {
  /** Direction of the wind in the xz plane (normalised internally). */
  readonly direction: readonly [number, number]
  /** Speed at which gusts travel, in metres per second. */
  readonly speed: number
  /** Overall bending strength, 0 to about 1.5. */
  readonly strength: number
}

/**
 * Light and atmosphere terms evaluated in material shaders.
 */
export class SceneLighting {
  /** The sky model. */
  readonly atmosphere: Atmosphere
  /** The cloud layer (for shadows). */
  readonly clouds: CloudLayer
  /** Time uniform in seconds. */
  readonly time: TslNode = uniform(0)
  /** Unit wind direction uniform. */
  readonly windDirection: TslNode
  /** Gust travel speed uniform. */
  readonly windSpeed: TslNode
  /** Bending strength uniform. */
  readonly windStrength: TslNode

  /**
   * Collects the light sources.
   *
   * @param atmosphere - Sky model.
   * @param clouds - Cloud layer.
   * @param wind - Wind settings.
   */
  constructor(atmosphere: Atmosphere, clouds: CloudLayer, wind: WindOptions) {
    this.atmosphere = atmosphere
    this.clouds = clouds
    this.windDirection = uniform(new Vector2(wind.direction[0], wind.direction[1]).normalize())
    this.windSpeed = uniform(wind.speed)
    this.windStrength = uniform(wind.strength)
  }

  /**
   * Wind gust intensity at a ground position: large soft patches that travel downwind.
   *
   * @param xz - TSL vec2 world position.
   * @returns TSL float, roughly 0 (calm) to 1 (strong gust).
   */
  gust(xz: TslNode): TslNode {
    const travel = this.windDirection.mul(this.time.mul(this.windSpeed))
    const p = xz.sub(travel)
    // Stretch the pattern across the wind so gusts form bands, as seen on real meadows.
    const across = vec2(this.windDirection.y.negate(), this.windDirection.x)
    const q = vec2(p.dot(this.windDirection).div(26), p.dot(across).div(58))
    const g = fbm2(q)
    return g.sub(0.28).mul(1.9).clamp(0, 1)
  }

  /**
   * Applies aerial perspective (extinction and in-scattering) to a surface colour.
   *
   * @param color - TSL vec3 surface radiance.
   * @param worldPosition - TSL vec3 world position of the surface.
   * @returns TSL vec3 radiance at the camera.
   */
  aerial(color: TslNode, worldPosition: TslNode): TslNode {
    const toPoint = worldPosition.sub(cameraPosition)
    const dist = length(toPoint)
    const dir = toPoint.div(max(dist, 1e-3))
    const extinction = vec3(GROUND_EXTINCTION[0], GROUND_EXTINCTION[1], GROUND_EXTINCTION[2])
    const t = exp(extinction.mul(dist).negate())
    const inscatter = this.atmosphere.horizonRadiance(dir)
    return color.mul(t).add(inscatter.mul(t.oneMinus()))
  }

  /**
   * Direct sunlight reaching a ground point after cloud shadows, as irradiance on a surface facing the sun.
   *
   * @param worldPosition - TSL vec3 world position.
   * @returns TSL vec3 irradiance.
   */
  sunAt(worldPosition: TslNode): TslNode {
    return this.atmosphere.sunIrradianceNode.mul(this.clouds.shadow(worldPosition))
  }

  /**
   * Sky irradiance on a surface with a given world normal (bright from above, darker and greener from below).
   *
   * @param normal - TSL vec3 unit world normal.
   * @returns TSL vec3 irradiance.
   */
  skyAt(normal: TslNode): TslNode {
    const up = normal.y.mul(0.5).add(0.5)
    const ground = vec3(0.16, 0.24, 0.08).mul(this.atmosphere.sunIrradianceNode.y.mul(0.06))
    return this.atmosphere.skyIrradianceNode.mul(up.mul(0.8).add(0.2)).add(ground.mul(float(1).sub(up)))
  }
}
