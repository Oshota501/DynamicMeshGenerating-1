/**
 * Physically based clear sky: single Rayleigh, Mie and ozone scattering integrated on the CPU into a
 * sky view look-up table, plus the sun and sky light that the ground, the grass and the clouds receive.
 *
 * @packageDocumentation
 */

import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, RepeatWrapping, ClampToEdgeWrapping, Vector3 } from 'three/webgpu'
import { Fn, abs, asin, atan, clamp, dot, float, max, select, sign, smoothstep, sqrt, texture, uniform, vec2, vec3 } from 'three/tsl'
import type { TslNode } from './tsl.js'

/** Radius of the ground sphere in metres. */
export const EARTH_RADIUS = 6360e3
/** Radius of the top of the atmosphere in metres. */
const TOP_RADIUS = 6460e3
/** Rayleigh scattering coefficients per metre for red, green and blue. */
const BETA_R = [5.802e-6, 13.558e-6, 33.1e-6] as const
/** Mie scattering coefficient per metre. */
const BETA_M_SCATTER = 3.996e-6
/** Mie extinction coefficient per metre. */
const BETA_M_EXTINCTION = 4.44e-6
/** Ozone absorption coefficients per metre. */
const BETA_O = [0.65e-6, 1.881e-6, 0.085e-6] as const
/** Rayleigh scale height in metres. */
const HEIGHT_R = 8000
/** Mie scale height in metres. */
const HEIGHT_M = 1200
/** Mie asymmetry factor. */
const MIE_G = 0.8
/** Ground albedo used for directions below the horizon. */
const GROUND_ALBEDO = [0.06, 0.1, 0.04] as const

/** Sky view table width (azimuth). */
const LUT_WIDTH = 256
/** Sky view table height (elevation, denser near the horizon). */
const LUT_HEIGHT = 160
/** Optical depth table resolution in altitude. */
const OD_HEIGHTS = 64
/** Optical depth table resolution in the cosine of the zenith angle. */
const OD_ANGLES = 256
/** Smallest zenith cosine stored in the optical depth table; lower directions are below the horizon. */
const OD_MU_MIN = -0.25

/** Three optical depths: Rayleigh, Mie and ozone, in metres of sea level density. */
type Depths = [number, number, number]

/**
 * Relative ozone density at an altitude (a tent centred at 25 km).
 *
 * @param h - Altitude in metres.
 * @returns Density from 0 to 1.
 */
function ozoneDensity(h: number): number {
  return Math.max(0, 1 - Math.abs(h - 25000) / 15000)
}

/**
 * Distance from a point inside a sphere to the sphere along a direction.
 *
 * @param r - Distance of the point from the planet centre.
 * @param mu - Cosine of the angle between the direction and the local up vector.
 * @param radius - Sphere radius.
 * @returns Distance in metres.
 */
function distanceToSphere(r: number, mu: number, radius: number): number {
  const disc = r * r * (mu * mu - 1) + radius * radius
  return -r * mu + Math.sqrt(Math.max(disc, 0))
}

/**
 * Distance to the ground along a direction, or `-1` when the ray misses the ground.
 *
 * @param r - Distance of the point from the planet centre.
 * @param mu - Cosine of the zenith angle of the direction.
 * @returns Distance in metres, or `-1`.
 */
function distanceToGround(r: number, mu: number): number {
  if (mu >= 0) return -1
  const disc = r * r * (mu * mu - 1) + EARTH_RADIUS * EARTH_RADIUS
  if (disc < 0) return -1
  return -r * mu - Math.sqrt(disc)
}

/**
 * Optical depths from a point to the top of the atmosphere, integrated numerically.
 *
 * @param h - Altitude in metres.
 * @param mu - Cosine of the zenith angle.
 * @returns The optical depths, or infinite depths when the ground blocks the ray.
 */
function integrateDepths(h: number, mu: number): Depths {
  const r = EARTH_RADIUS + h
  if (distanceToGround(r, mu) > 0) return [Infinity, Infinity, Infinity]
  const length = distanceToSphere(r, mu, TOP_RADIUS)
  const steps = 40
  const dt = length / steps
  let dr = 0
  let dm = 0
  let dz = 0
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt
    const hi = Math.sqrt(r * r + t * t + 2 * r * t * mu) - EARTH_RADIUS
    dr += Math.exp(-hi / HEIGHT_R) * dt
    dm += Math.exp(-hi / HEIGHT_M) * dt
    dz += ozoneDensity(hi) * dt
  }
  return [dr, dm, dz]
}

/** A table of optical depths to the top of the atmosphere indexed by altitude and zenith cosine. */
class DepthTable {
  /** Interleaved Rayleigh, Mie and ozone depths. */
  private readonly data = new Float64Array(OD_HEIGHTS * OD_ANGLES * 3)

  /** Fills the table. */
  constructor() {
    for (let i = 0; i < OD_HEIGHTS; i++) {
      const h = this.heightAt(i)
      for (let j = 0; j < OD_ANGLES; j++) {
        const mu = OD_MU_MIN + ((1 - OD_MU_MIN) * j) / (OD_ANGLES - 1)
        const d = integrateDepths(h, mu)
        const k = (i * OD_ANGLES + j) * 3
        // Store a large finite value for blocked rays so interpolation stays finite.
        this.data[k] = Math.min(d[0], 1e9)
        this.data[k + 1] = Math.min(d[1], 1e9)
        this.data[k + 2] = Math.min(d[2], 1e9)
      }
    }
  }

  /**
   * Altitude of a table row (quadratic spacing, dense near the ground).
   *
   * @param i - Row index.
   * @returns Altitude in metres.
   */
  private heightAt(i: number): number {
    const s = i / (OD_HEIGHTS - 1)
    return s * s * (TOP_RADIUS - EARTH_RADIUS)
  }

  /**
   * Bilinearly interpolated optical depths.
   *
   * @param h - Altitude in metres.
   * @param mu - Cosine of the zenith angle.
   * @returns The optical depths.
   */
  lookup(h: number, mu: number): Depths {
    const s = Math.sqrt(Math.min(Math.max(h, 0), TOP_RADIUS - EARTH_RADIUS) / (TOP_RADIUS - EARTH_RADIUS))
    const fi = s * (OD_HEIGHTS - 1)
    const fj = ((Math.min(Math.max(mu, OD_MU_MIN), 1) - OD_MU_MIN) / (1 - OD_MU_MIN)) * (OD_ANGLES - 1)
    const i0 = Math.min(Math.floor(fi), OD_HEIGHTS - 2)
    const j0 = Math.min(Math.floor(fj), OD_ANGLES - 2)
    const ti = fi - i0
    const tj = fj - j0
    const out: Depths = [0, 0, 0]
    for (let c = 0; c < 3; c++) {
      const a = this.data[(i0 * OD_ANGLES + j0) * 3 + c] ?? 0
      const b = this.data[(i0 * OD_ANGLES + j0 + 1) * 3 + c] ?? 0
      const d = this.data[((i0 + 1) * OD_ANGLES + j0) * 3 + c] ?? 0
      const e = this.data[((i0 + 1) * OD_ANGLES + j0 + 1) * 3 + c] ?? 0
      out[c] = (a + (b - a) * tj) * (1 - ti) + (d + (e - d) * tj) * ti
    }
    return out
  }
}

/**
 * Transmittance for a set of optical depths.
 *
 * @param d - Rayleigh, Mie and ozone optical depths.
 * @returns RGB transmittance.
 */
function transmittance(d: Depths): [number, number, number] {
  return [0, 1, 2].map((c) =>
    Math.exp(-((BETA_R[c] ?? 0) * d[0] + BETA_M_EXTINCTION * d[1] + (BETA_O[c] ?? 0) * d[2])),
  ) as [number, number, number]
}

/**
 * Rayleigh phase function.
 *
 * @param cosTheta - Cosine of the scattering angle.
 * @returns Phase value per steradian.
 */
function rayleighPhase(cosTheta: number): number {
  return (3 / (16 * Math.PI)) * (1 + cosTheta * cosTheta)
}

/**
 * Cornette-Shanks Mie phase function.
 *
 * @param cosTheta - Cosine of the scattering angle.
 * @returns Phase value per steradian.
 */
function miePhase(cosTheta: number): number {
  const g = MIE_G
  const k = (3 / (8 * Math.PI)) * ((1 - g * g) / (2 + g * g))
  return (k * (1 + cosTheta * cosTheta)) / Math.pow(1 + g * g - 2 * g * cosTheta, 1.5)
}

/**
 * Elevation angle of a table row centre. Rows follow `v = 0.5 + 0.5 sign(l) sqrt(|l| / (π/2))`.
 *
 * @param v - Normalised row coordinate in `[0, 1]`.
 * @returns Elevation in radians.
 */
function elevationFromV(v: number): number {
  const s = (v - 0.5) * 2
  return Math.sign(s) * s * s * (Math.PI / 2)
}

/** Options for {@link Atmosphere}. */
export interface AtmosphereOptions {
  /** Unit vector pointing at the sun. */
  readonly sunDirection: Vector3
  /** Solar irradiance at the top of the atmosphere, in the scene's linear units. */
  readonly sunIntensity: number
}

/**
 * The sky model. Construction integrates the scattering on the CPU (a few tens of milliseconds);
 * the GPU only reads the resulting table.
 */
export class Atmosphere {
  /** Unit vector pointing at the sun. */
  readonly sunDirection: Vector3
  /** Sun irradiance on a surface facing the sun at ground level (after extinction). */
  readonly sunIrradiance: Vector3
  /** Sky irradiance on a horizontal surface at ground level. */
  readonly skyIrradiance: Vector3
  /** Sky view look-up table (half float RGBA). */
  readonly lut: DataTexture
  /** Uniform holding {@link sunDirection}. */
  readonly sunDirectionNode: TslNode
  /** Uniform holding {@link sunIrradiance}. */
  readonly sunIrradianceNode: TslNode
  /** Uniform holding {@link skyIrradiance}. */
  readonly skyIrradianceNode: TslNode
  /** TSL function `dir → vec3 radiance` reading the table (no sun disk). */
  readonly skyRadiance: TslNode
  /** TSL function `dir → vec3 radiance` of the sky including the sun disk. */
  readonly skyWithSun: TslNode

  /**
   * Integrates the sky for a sun direction.
   *
   * @param options - Sun direction and intensity.
   */
  constructor(options: AtmosphereOptions) {
    this.sunDirection = options.sunDirection.clone().normalize()
    const sun = this.sunDirection
    const intensity = options.sunIntensity
    const table = new DepthTable()
    const cameraR = EARTH_RADIUS + 2

    const sunT = transmittance(table.lookup(2, sun.y))
    this.sunIrradiance = new Vector3(sunT[0], sunT[1], sunT[2]).multiplyScalar(intensity)

    const half = new Uint16Array(LUT_WIDTH * LUT_HEIGHT * 4)
    const radiance = new Float32Array(LUT_WIDTH * LUT_HEIGHT * 3)
    const steps = 40
    const dir = new Vector3()
    const p = new Vector3()
    for (let row = 0; row < LUT_HEIGHT; row++) {
      const el = elevationFromV((row + 0.5) / LUT_HEIGHT)
      const mu = Math.sin(el)
      const ground = distanceToGround(cameraR, mu)
      const length = ground > 0 ? ground : distanceToSphere(cameraR, mu, TOP_RADIUS)
      for (let col = 0; col < LUT_WIDTH; col++) {
        const az = ((col + 0.5) / LUT_WIDTH - 0.5) * Math.PI * 2
        dir.set(Math.sin(az) * Math.cos(el), mu, -Math.cos(az) * Math.cos(el))
        const cosTheta = dir.dot(sun)
        let viewR = 0
        let viewM = 0
        let viewO = 0
        let sumR = [0, 0, 0]
        let sumM = [0, 0, 0]
        let prevT = 0
        for (let i = 0; i < steps; i++) {
          // Quadratic spacing puts more samples close to the camera.
          const t1 = length * ((i + 1) / steps) ** 2
          const dt = t1 - prevT
          const t = prevT + dt * 0.5
          prevT = t1
          p.set(dir.x * t, cameraR + dir.y * t, dir.z * t)
          const r = p.length()
          const h = r - EARTH_RADIUS
          const densR = Math.exp(-h / HEIGHT_R)
          const densM = Math.exp(-h / HEIGHT_M)
          const densO = ozoneDensity(h)
          viewR += densR * dt * 0.5
          viewM += densM * dt * 0.5
          viewO += densO * dt * 0.5
          const muSun = p.dot(sun) / r
          const light = table.lookup(h, muSun)
          const tr = transmittance([viewR + light[0], viewM + light[1], viewO + light[2]])
          sumR = sumR.map((s, c) => s + (tr[c] ?? 0) * densR * dt)
          sumM = sumM.map((s, c) => s + (tr[c] ?? 0) * densM * dt)
          viewR += densR * dt * 0.5
          viewM += densM * dt * 0.5
          viewO += densO * dt * 0.5
        }
        const pr = rayleighPhase(cosTheta)
        const pm = miePhase(cosTheta)
        const k = (row * LUT_WIDTH + col) * 3
        for (let c = 0; c < 3; c++) {
          let value = intensity * ((BETA_R[c] ?? 0) * (sumR[c] ?? 0) * pr + BETA_M_SCATTER * (sumM[c] ?? 0) * pm)
          // A weak isotropic term stands in for multiple scattering, which lifts the horizon slightly.
          value += intensity * ((BETA_R[c] ?? 0) * (sumR[c] ?? 0) + BETA_M_SCATTER * (sumM[c] ?? 0)) * 0.012
          radiance[k + c] = value
        }
        if (ground > 0) {
          // Lit ground seen through the haze.
          const viewT = transmittance([viewR, viewM, viewO])
          for (let c = 0; c < 3; c++) {
            const lit = ((GROUND_ALBEDO[c] ?? 0) / Math.PI) * (this.sunIrradiance.getComponent(c) * Math.max(sun.y, 0) * 1.4)
            radiance[k + c] = (radiance[k + c] ?? 0) + lit * (viewT[c] ?? 0)
          }
        }
      }
    }

    // Cosine weighted integral of the upper hemisphere gives the sky irradiance on flat ground.
    const sky = [0, 0, 0]
    for (let row = 0; row < LUT_HEIGHT; row++) {
      const e0 = elevationFromV(row / LUT_HEIGHT)
      const e1 = elevationFromV((row + 1) / LUT_HEIGHT)
      if (e1 <= 0) continue
      const lo = Math.max(e0, 0)
      const el = (lo + e1) / 2
      const dEl = e1 - lo
      const dAz = (Math.PI * 2) / LUT_WIDTH
      for (let col = 0; col < LUT_WIDTH; col++) {
        const k = (row * LUT_WIDTH + col) * 3
        const w = Math.sin(el) * Math.cos(el) * dEl * dAz
        for (let c = 0; c < 3; c++) sky[c] = (sky[c] ?? 0) + (radiance[k + c] ?? 0) * w
      }
    }
    this.skyIrradiance = new Vector3(sky[0], sky[1], sky[2])

    for (let i = 0; i < LUT_WIDTH * LUT_HEIGHT; i++) {
      for (let c = 0; c < 3; c++) half[i * 4 + c] = DataUtils.toHalfFloat(Math.min(radiance[i * 3 + c] ?? 0, 60000))
      half[i * 4 + 3] = DataUtils.toHalfFloat(1)
    }
    this.lut = new DataTexture(half, LUT_WIDTH, LUT_HEIGHT, RGBAFormat, HalfFloatType)
    this.lut.wrapS = RepeatWrapping
    this.lut.wrapT = ClampToEdgeWrapping
    this.lut.magFilter = LinearFilter
    this.lut.minFilter = LinearFilter
    this.lut.generateMipmaps = false
    this.lut.needsUpdate = true

    this.sunDirectionNode = uniform(this.sunDirection)
    this.sunIrradianceNode = uniform(this.sunIrradiance)
    this.skyIrradianceNode = uniform(this.skyIrradiance)

    const lut = this.lut
    this.skyRadiance = Fn(([d]: TslNode[]) => {
      const az = atan(d.x, d.z.negate())
      const u = az.div(Math.PI * 2).add(0.5)
      const el = asin(clamp(d.y, -1, 1))
      const v = sign(el).mul(sqrt(abs(el).div(Math.PI / 2))).mul(0.5).add(0.5)
      return texture(lut, vec2(u, v)).rgb
    })

    const sunNode = this.sunDirectionNode
    const sunE = this.sunIrradianceNode
    const skyRadiance = this.skyRadiance
    // Sun disk: 0.27 degree radius with limb darkening, clamped to stay inside half float range.
    const cosDisk = Math.cos((0.2666 * Math.PI) / 180)
    const solidAngle = 2 * Math.PI * (1 - cosDisk)
    this.skyWithSun = Fn(([d]: TslNode[]) => {
      const c = dot(d, sunNode)
      const edge = smoothstep(cosDisk - 0.000004, cosDisk + 0.000004, c)
      const limb = sqrt(max(float(1).sub(float(1).sub(c).div(1 - cosDisk)), 0)).mul(0.6).add(0.4)
      const disk = sunE.div(solidAngle).mul(edge).mul(limb).min(vec3(2000))
      return skyRadiance(d).add(select(d.y.greaterThan(-0.01), disk, vec3(0)))
    })
  }

  /**
   * Builds TSL for the sky seen just above the horizon in the direction of a point, used for aerial perspective.
   *
   * @param direction - TSL vec3 unit direction from the camera.
   * @returns TSL vec3 radiance.
   */
  horizonRadiance(direction: TslNode): TslNode {
    const flat = vec3(direction.x, max(direction.y, 0.02), direction.z).normalize()
    return this.skyRadiance(flat)
  }

  /** Frees the look-up table. */
  dispose(): void {
    this.lut.dispose()
  }
}
