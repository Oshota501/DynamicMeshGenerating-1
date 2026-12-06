/**
 * Volumetric fair-weather cumulus. Tileable Perlin-Worley and Worley noise volumes are generated once
 * with compute shaders; the sky shader ray marches a curved cloud layer through them, lighting each
 * sample with a short march toward the sun, a multiple scattering approximation and sky ambient light.
 *
 * @packageDocumentation
 */

import { RepeatWrapping, Storage3DTexture, StorageTexture, LinearFilter, type WebGPURenderer } from 'three/webgpu'
import {
  Break,
  Fn,
  If,
  Loop,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  instanceIndex,
  max,
  min,
  mix,
  pow,
  smoothstep,
  sqrt,
  texture,
  texture3D,
  textureStore,
  uniform,
  uvec2,
  uvec3,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { EARTH_RADIUS, type Atmosphere } from './atmosphere.js'
import { hash33, type TslNode } from './tsl.js'

/** Edge length of the base shape noise volume. */
const SHAPE_SIZE = 128
/** Edge length of the detail noise volume. */
const DETAIL_SIZE = 32
/** Edge length of the 2D coverage map. */
const WEATHER_SIZE = 512
/** Cumulus cells per side of the coverage map. */
const CLOUD_CELLS = 20
/** Size of the coverage map in metres. */
const WEATHER_METRES = 42000
/** Extinction per metre at density 1 (cumulus are optically thick: 0.05–0.15 per metre). */
const EXTINCTION = 0.07
/**
 * March steps in metres: `[fraction of the distance, shortest, longest]`. Fine steps resolve the
 * first few metres of a cloud surface, where its shading is decided; coarse steps cross empty sky.
 */
const FINE_STEP = [0.0015, 6, 48] as const
const COARSE_STEP = [0.008, 40, 320] as const
/** Fine steps marched past the last non-empty sample before switching back to coarse steps. */
const FINE_RUN = 8

/** Tunable cloud layer parameters. */
export interface CloudOptions {
  /** Cloud base altitude in metres. */
  readonly bottom: number
  /** Cloud top altitude in metres. */
  readonly top: number
  /** Fraction of the sky covered, from 0 to 1. */
  readonly coverage: number
  /** Wind velocity in metres per second along x and z. */
  readonly wind: readonly [number, number]
  /** Most ray march iterations per pixel; rays stop earlier when they leave the layer or turn opaque. */
  readonly steps: number
}

/**
 * Maps a value from one range to another without clamping.
 *
 * @param v - TSL value.
 * @param l0 - Input low.
 * @param h0 - Input high.
 * @param l1 - Output low.
 * @param h1 - Output high.
 * @returns TSL remapped value.
 */
function remap(v: TslNode, l0: TslNode, h0: TslNode, l1: TslNode, h1: TslNode): TslNode {
  return float(l1).add(float(v).sub(l0).mul(float(h1).sub(l1)).div(float(h0).sub(l0)))
}

/** Tileable 3D gradient noise: `(p, period) → [-1, 1]`. */
const tilePerlin: TslNode = Fn(([p, period]: TslNode[]) => {
  const i: TslNode = floor(p).toVar()
  const f: TslNode = fract(p).toVar()
  const u: TslNode = f.mul(f).mul(f).mul(f.mul(f.mul(6).sub(15)).add(10)).toVar()
  /**
   * Gradient contribution of one lattice corner.
   *
   * @param ox - Corner offset along x.
   * @param oy - Corner offset along y.
   * @param oz - Corner offset along z.
   * @returns TSL float.
   */
  const corner = (ox: number, oy: number, oz: number): TslNode => {
    const c = i.add(vec3(ox, oy, oz)).mod(period)
    const g = hash33(c).mul(2).sub(1).normalize()
    return dot(g, f.sub(vec3(ox, oy, oz)))
  }
  const x00 = mix(corner(0, 0, 0), corner(1, 0, 0), u.x)
  const x10 = mix(corner(0, 1, 0), corner(1, 1, 0), u.x)
  const x01 = mix(corner(0, 0, 1), corner(1, 0, 1), u.x)
  const x11 = mix(corner(0, 1, 1), corner(1, 1, 1), u.x)
  return mix(mix(x00, x10, u.y), mix(x01, x11, u.y), u.z)
}).setLayout({
  name: 'cloudTilePerlin',
  type: 'float',
  inputs: [
    { name: 'p', type: 'vec3' },
    { name: 'period', type: 'float' },
  ],
})

/** Tileable inverted 3D Worley noise: `(p, period) → [0, 1]`, 1 at feature points. */
const tileWorley: TslNode = Fn(([p, period]: TslNode[]) => {
  const i: TslNode = floor(p).toVar()
  const f: TslNode = fract(p).toVar()
  const best = float(1e4).toVar()
  for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        const o = vec3(x, y, z)
        const cell = i.add(o).add(period).mod(period)
        const d = o.add(hash33(cell)).sub(f)
        best.assign(min(best, dot(d, d)))
      }
    }
  }
  return float(1).sub(sqrt(best)).clamp(0, 1)
}).setLayout({
  name: 'cloudTileWorley',
  type: 'float',
  inputs: [
    { name: 'p', type: 'vec3' },
    { name: 'period', type: 'float' },
  ],
})

/**
 * Tileable 2D Worley cells: `(p, period) → vec2(1 - distance to the nearest feature point, random value of that cell)`.
 */
const worleyCells: TslNode = Fn(([p, period]: TslNode[]) => {
  const i: TslNode = floor(p).toVar()
  const f: TslNode = fract(p).toVar()
  const best = float(1e4).toVar()
  const id = float(0).toVar()
  for (let y = -1; y <= 1; y++) {
    for (let x = -1; x <= 1; x++) {
      const o = vec2(x, y)
      const cell = i.add(o).add(period).mod(period)
      const r = hash33(vec3(cell, 7.31)).toVar()
      const d = o.add(r.xy).sub(f)
      const dd = dot(d, d).toVar()
      If(dd.lessThan(best), () => {
        best.assign(dd)
        id.assign(r.z)
      })
    }
  }
  return vec2(float(1).sub(sqrt(best)).clamp(0, 1), id)
}).setLayout({
  name: 'cloudWorleyCells',
  type: 'vec2',
  inputs: [
    { name: 'p', type: 'vec2' },
    { name: 'period', type: 'float' },
  ],
})

/**
 * Three octave Worley fractal at a base frequency, tileable over the unit cube.
 *
 * @param uvw - TSL vec3 in `[0, 1)`.
 * @param frequency - Base cell count per tile.
 * @returns TSL float in `[0, 1]`.
 */
function worleyFbm(uvw: TslNode, frequency: number): TslNode {
  return tileWorley(uvw.mul(frequency), float(frequency))
    .mul(0.625)
    .add(tileWorley(uvw.mul(frequency * 2), float(frequency * 2)).mul(0.25))
    .add(tileWorley(uvw.mul(frequency * 4), float(frequency * 4)).mul(0.125))
}

/**
 * Tileable gradient noise fractal, roughly in `[-1, 1]`.
 *
 * @param uvw - TSL vec3 in `[0, 1)`.
 * @param frequency - Base cell count per tile.
 * @param octaves - Octave count.
 * @returns TSL float.
 */
function perlinFbm(uvw: TslNode, frequency: number, octaves: number): TslNode {
  let sum: TslNode = float(0)
  let amplitude = 1
  for (let o = 0; o < octaves; o++) {
    const fq = frequency * 2 ** o
    sum = sum.add(tilePerlin(uvw.mul(fq), float(fq)).mul(amplitude))
    amplitude *= 0.5
  }
  return sum
}

/**
 * GPU noise volumes and the ray marcher for a cumulus layer.
 */
export class CloudLayer {
  /** Base shape volume: Perlin-Worley in R, Worley octaves in G, B and A. */
  readonly shape: Storage3DTexture
  /** Detail erosion volume: Worley octaves in R, G and B. */
  readonly detail: Storage3DTexture
  /** 2D coverage map. */
  readonly weather: StorageTexture
  /** Time uniform in seconds, used to drift the clouds with the wind. */
  readonly time: TslNode = uniform(0)
  /** Coverage uniform, 0 to 1. */
  readonly coverage: TslNode
  /** Layer parameters. */
  private readonly options: CloudOptions
  /** The sky model that lights the clouds. */
  private readonly atmosphere: Atmosphere
  /** TSL function: density with detail erosion, `vec3 → float`. */
  private readonly densityDetailed: TslNode
  /** TSL function: density without detail erosion, `vec3 → float`. */
  private readonly densityCoarse: TslNode

  /**
   * Allocates the noise volumes and fills them with compute shaders.
   *
   * @param renderer - Initialised WebGPU renderer.
   * @param atmosphere - Sky model for sun and ambient light.
   * @param options - Layer parameters.
   */
  constructor(renderer: WebGPURenderer, atmosphere: Atmosphere, options: CloudOptions) {
    this.options = options
    this.atmosphere = atmosphere
    this.coverage = uniform(options.coverage)

    this.shape = new Storage3DTexture(SHAPE_SIZE, SHAPE_SIZE, SHAPE_SIZE)
    this.detail = new Storage3DTexture(DETAIL_SIZE, DETAIL_SIZE, DETAIL_SIZE)
    this.weather = new StorageTexture(WEATHER_SIZE, WEATHER_SIZE)
    for (const t of [this.shape, this.detail, this.weather]) {
      t.wrapS = RepeatWrapping
      t.wrapT = RepeatWrapping
      t.magFilter = LinearFilter
      t.minFilter = LinearFilter
      t.generateMipmaps = false
    }
    this.shape.wrapR = RepeatWrapping
    this.detail.wrapR = RepeatWrapping

    const shapeTex = this.shape
    const fillShape = Fn(() => {
      const n = SHAPE_SIZE
      const x = instanceIndex.mod(n)
      const y = instanceIndex.div(n).mod(n)
      const z = instanceIndex.div(n * n)
      const uvw = vec3(float(x), float(y), float(z)).add(0.5).div(n).toVar()
      const g = worleyFbm(uvw, 4).toVar()
      const b = worleyFbm(uvw, 8)
      const a = worleyFbm(uvw, 16)
      // Perlin-Worley: gradient noise remapped by the Worley fractal gives round, connected lobes.
      const perlin = perlinFbm(uvw, 4, 6).mul(0.65).add(0.5).clamp(0, 1).toVar()
      const r = remap(perlin, 0, 1, g, 1).clamp(0, 1)
      textureStore(shapeTex, uvec3(x, y, z), vec4(r, g, b, a))
    })().compute(SHAPE_SIZE ** 3, [64])

    const detailTex = this.detail
    const fillDetail = Fn(() => {
      const n = DETAIL_SIZE
      const x = instanceIndex.mod(n)
      const y = instanceIndex.div(n).mod(n)
      const z = instanceIndex.div(n * n)
      const uvw = vec3(float(x), float(y), float(z)).add(0.5).div(n).toVar()
      textureStore(detailTex, uvec3(x, y, z), vec4(worleyFbm(uvw, 2), worleyFbm(uvw, 4), worleyFbm(uvw, 8), 1))
    })().compute(DETAIL_SIZE ** 3, [64])

    const weatherTex = this.weather
    const fillWeather = Fn(() => {
      const n = WEATHER_SIZE
      const x = instanceIndex.mod(n)
      const y = instanceIndex.div(n)
      const uv = vec2(float(x), float(y)).add(0.5).div(n).toVar()
      // R: one Worley cell per cumulus (1 at the cell centre). G: large clusters where clouds grow bigger.
      // B: smooth noise at the cell scale that sets the size and height of the clouds. It must be
      // continuous: a per-cell random value would cut vertical walls through clouds at cell borders.
      const cells = worleyCells(uv.mul(CLOUD_CELLS), float(CLOUD_CELLS)).toVar()
      const clusters = perlinFbm(vec3(uv, 0.37), 3, 4).mul(0.7).add(0.5).clamp(0, 1)
      const grade = perlinFbm(vec3(uv, 0.71), CLOUD_CELLS, 2).mul(1.1).add(0.5).clamp(0, 1)
      textureStore(weatherTex, uvec2(x, y), vec4(cells.x, clusters, grade, 1))
    })().compute(WEATHER_SIZE ** 2, [64])

    void renderer.compute([fillShape, fillDetail, fillWeather])

    // Texture reads cannot live in WGSL functions generated with setLayout(), so these are inlined.
    this.densityDetailed = Fn(([p]: TslNode[]) => this.densityExpression(p, true))
    this.densityCoarse = Fn(([p]: TslNode[]) => this.densityExpression(p, false))
  }

  /** Releases the noise textures. */
  dispose(): void {
    this.shape.dispose()
    this.detail.dispose()
    this.weather.dispose()
  }

  /**
   * Height above the curved ground for a world position near the origin (parabolic approximation).
   *
   * @param p - TSL vec3 world position in metres.
   * @returns TSL float altitude.
   */
  private altitude(p: TslNode): TslNode {
    return p.y.add(p.x.mul(p.x).add(p.z.mul(p.z)).div(2 * EARTH_RADIUS))
  }

  /**
   * Distance along a ray to a given altitude, for rays starting below it.
   *
   * @param o - TSL vec3 ray origin.
   * @param d - TSL vec3 unit direction.
   * @param h - Target altitude in metres.
   * @returns TSL float distance (positive).
   */
  private distanceToAltitude(o: TslNode, d: TslNode, h: number): TslNode {
    const a = d.x.mul(d.x).add(d.z.mul(d.z)).div(2 * EARTH_RADIUS)
    const b = d.y.add(o.x.mul(d.x).add(o.z.mul(d.z)).div(EARTH_RADIUS))
    const c = this.altitude(o).sub(h)
    const disc = max(b.mul(b).sub(a.mul(c).mul(4)), 0)
    return c.mul(-2).div(b.add(sqrt(disc)).max(1e-6))
  }

  /**
   * Cloud density at a world position.
   *
   * @param p - TSL vec3 world position.
   * @param detailed - Whether to erode with the detail volume.
   * @returns TSL float extinction scale (0 outside clouds).
   */
  density(p: TslNode, detailed: boolean): TslNode {
    return detailed ? this.densityDetailed(p) : this.densityCoarse(p)
  }

  /**
   * Builds the density expression.
   *
   * @param p - TSL vec3 world position.
   * @param detailed - Whether to erode with the detail volume.
   * @returns TSL float extinction scale (0 outside clouds).
   */
  private densityExpression(p: TslNode, detailed: boolean): TslNode {
    const { bottom, top } = this.options
    const h = this.altitude(p).sub(bottom).div(top - bottom).toVar()
    const wind = vec3(this.options.wind[0], 0, this.options.wind[1]).mul(this.time)
    const q = p.add(wind)
    const weather = texture(this.weather, q.xz.div(WEATHER_METRES)).toVar()
    // One cumulus per Worley cell, if the cell's random value passes a threshold that drops with the
    // coverage and inside clusters (G); cells with higher values grow larger and taller clouds.
    const cluster = smoothstep(0.25, 0.8, weather.y).toVar()
    const threshold = float(1).sub(this.coverage.mul(cluster.mul(1.2).add(0.4))).clamp(0.02, 0.98).toVar()
    const grade = weather.z.sub(threshold).div(threshold.oneMinus()).clamp(0, 1).toVar()
    // The Worley value is at most about 0.5 on a cell border, so a size of 0.5 or less keeps every
    // cloud inside its cell.
    const size = smoothstep(0, 0.15, grade).mul(mix(0.24, 0.5, pow(grade, 0.8))).toVar()
    const footprint = weather.x.sub(size.oneMinus()).div(max(size, 1e-3)).clamp(0, 1).toVar()
    // Most of the sky is clear: the 3D noise is only read above a cloud's footprint.
    const density = float(0).toVar()
    If(footprint.greaterThan(0).and(h.greaterThan(0)).and(h.lessThan(1)), () => {
      // Big cumulus tower up (mediocris), small ones stay flat (humilis).
      const towers = mix(0.32, 1, pow(grade, 1.5)).toVar()
      const hh = h.div(towers).toVar()
      const shape = texture3D(this.shape, q.div(2300)).toVar()
      const lowFbm = shape.y.mul(0.625).add(shape.z.mul(0.25)).add(shape.w.mul(0.125))
      // Perlin-Worley eroded by the low Worley octaves; most values fall in 0.66..1, so stretch that range.
      const base = remap(shape.x, lowFbm.sub(1), 1, 0, 1)
        .sub(0.66)
        .div(0.32)
        .clamp(0, 1)
        .mul(smoothstep(0, 0.07, h))
        .mul(smoothstep(1, 0.7, hh))
      // Domes: the footprint must exceed 1 - sqrt(1 - h²), a hemisphere over the cell; a soft band
      // around that surface lets the noise carve the puffy edges.
      const hc = hh.min(1)
      const dome = float(1).sub(sqrt(float(1).sub(hc.mul(hc)))).toVar()
      const cov = footprint.sub(dome.mul(0.8)).div(0.55).clamp(0, 1).toVar()
      let d: TslNode = base.sub(cov.oneMinus()).div(max(cov, 1e-3)).clamp(0, 1).mul(cov)
      if (detailed) {
        // Two scales of detail: billows of 50–200 m and small curls of 15–60 m.
        const drift = q.add(wind.mul(0.5)).toVar()
        const det = texture3D(this.detail, drift.div(420)).toVar()
        const fineDet = texture3D(this.detail, drift.div(127).add(0.37)).toVar()
        const hf = det.x.mul(0.625).add(det.y.mul(0.25)).add(det.z.mul(0.125)).mul(0.72).add(fineDet.x.mul(0.6).add(fineDet.y.mul(0.4)).mul(0.28))
        // Wispy at the base, billowing cauliflower toward the top.
        const modifier = mix(hf, hf.oneMinus(), clamp(hh.mul(10), 0, 1))
        d = remap(d, modifier.mul(0.5), 1, 0, 1)
      }
      // Liquid water rises steeply inside the boundary, which gives cumulus their crisp outlines.
      density.assign(d.mul(4).clamp(0, 1))
    })
    return density
  }

  /**
   * Fraction of direct sunlight reaching a ground point through the clouds (soft cloud shadows).
   *
   * @param p - TSL vec3 world position on the ground.
   * @returns TSL float from 0 (fully shadowed) to 1.
   */
  shadow(p: TslNode): TslNode {
    const sun = this.atmosphere.sunDirectionNode
    const { bottom, top } = this.options
    const thickness = top - bottom
    let od: TslNode = float(0)
    for (const f of [0.12, 0.35, 0.6]) {
      const h = bottom + thickness * f
      const q = p.add(sun.mul(float(h).sub(p.y).div(sun.y)))
      od = od.add(this.density(q, false))
    }
    return exp(od.mul(-thickness * 0.33 * EXTINCTION * 0.6)).mul(0.9).add(0.1)
  }

  /**
   * Ray marches the cloud layer from the camera.
   *
   * @param origin - TSL vec3 camera position.
   * @param dir - TSL vec3 unit view direction.
   * @param background - TSL vec3 sky radiance behind the clouds.
   * @param jitter - TSL float in `[0, 1)` that offsets the samples per pixel.
   * @returns TSL vec3 radiance of sky and clouds.
   */
  march(origin: TslNode, dir: TslNode, background: TslNode, jitter: TslNode): TslNode {
    const { bottom, top, steps } = this.options
    const atmosphere = this.atmosphere
    const sun = atmosphere.sunDirectionNode
    const sunE = atmosphere.sunIrradianceNode
    const skyE = atmosphere.skyIrradianceNode
    const result = vec3(background).toVar()
    If(dir.y.greaterThan(-0.01), () => {
      const t0 = this.distanceToAltitude(origin, dir, bottom).toVar()
      const t1 = min(this.distanceToAltitude(origin, dir, top), t0.add(36000)).toVar()
      If(t0.lessThan(90000), () => {
        const transmittance = float(1).toVar()
        const light = vec3(0).toVar()
        const depthSum = float(0).toVar()
        const weightSum = float(0).toVar()
        const cosTheta = dot(dir, sun).toVar()
        // Dual-lobe Henyey-Greenstein phase: strong forward peak (silver lining) plus some back scatter.
        const hg = (g: number, c: TslNode, scale = 1): TslNode => {
          const gg = g * scale
          return float((1 - gg * gg) / (4 * Math.PI)).div(pow(float(1 + gg * gg).sub(c.mul(2 * gg)), 1.5))
        }
        /**
         * Adds the light scattered toward the camera over one step and attenuates the ray.
         *
         * @param p - Sample position.
         * @param t - Sample distance along the ray.
         * @param density - Cloud density at the sample.
         * @param dt - Step length.
         */
        const integrate = (p: TslNode, t: TslNode, density: TslNode, dt: TslNode): void => {
          const sigma = density.mul(EXTINCTION).toVar()
          // Light march toward the sun with growing steps.
          const od = float(0).toVar()
          let dist = 0
          for (const len of [12, 24, 48, 100, 200, 400, 800]) {
            const s = dist + len * 0.5
            od.addAssign(this.density(p.add(sun.mul(s)), false).mul(len))
            dist += len
          }
          od.mulAssign(EXTINCTION)
          const h = this.altitude(p).sub(bottom).div(top - bottom).clamp(0, 1)
          // Single scattering plus three octaves approximating multiple scattering (Wrenninge):
          // each octave is less extinguished and less anisotropic, which keeps thick clouds bright.
          const sunLight = vec3(0).toVar()
          for (let o = 0; o < 4; o++) {
            const a = 0.25 ** o
            const b = 0.7 ** o
            const c = 0.5 ** o
            const phase = mix(hg(0.8, cosTheta, c), hg(-0.3, cosTheta, c), 0.35)
            sunLight.addAssign(sunE.mul(exp(od.mul(-a))).mul(phase).mul(b))
          }
          // Powder effect: crevices facing the viewer darken when the sun is behind the viewer.
          const powder = mix(float(1), float(1).sub(exp(od.mul(-3))).mul(0.6).add(0.4), max(cosTheta.negate(), 0).mul(0.6))
          // Ambient: blue sky light from above, light reflected by the green hills from below.
          const skyAmbient = skyE.mul(mix(0.15, 0.55, pow(h, 0.7))).div(Math.PI)
          const groundAmbient = vec3(0.06, 0.07, 0.045).mul(sunE.mul(sun.y)).div(Math.PI).mul(pow(float(1).sub(h), 3).mul(0.5))
          const scatter = sunLight.mul(powder).add(skyAmbient).add(groundAmbient).mul(sigma)
          // Energy conserving integration over the step (Hillaire).
          const stepT = exp(sigma.mul(dt).negate())
          const integral = scatter.sub(scatter.mul(stepT)).div(sigma)
          light.addAssign(integral.mul(transmittance))
          const w = transmittance.mul(stepT.oneMinus())
          depthSum.addAssign(t.mul(w))
          weightSum.addAssign(w)
          transmittance.mulAssign(stepT)
        }
        // Steps grow with distance, so that a cloud gets about the same number of samples wherever it
        // is on screen. Empty space is crossed with coarse steps using the cheap density; on a hit the
        // march backs up one coarse step and continues with fine steps until the cloud is left behind.
        // Where a fine step enters a cloud, the march backs up again and approaches the surface with
        // short steps: the brightness of a cumulus is decided in its first few metres.
        const stepAt = (t: TslNode, [k, lo, hi]: readonly [number, number, number]): TslNode => clamp(t.mul(k), lo, hi)
        const t = t0.add(jitter.mul(stepAt(t0, COARSE_STEP))).toVar()
        // The march is fine while t is below this distance, and short while t is below the next one.
        const fineUntil = float(0).toVar()
        const shortUntil = float(0).toVar()
        const wasEmpty = float(1).toVar()
        Loop({ start: 0, end: steps, name: 'step' } as TslNode, () => {
          If(t.greaterThan(t1).or(transmittance.lessThan(0.008)), () => {
            Break()
          })
          const p = origin.add(dir.mul(t)).toVar()
          If(t.greaterThanEqual(fineUntil), () => {
            const coarse = stepAt(t, COARSE_STEP).toVar()
            If(this.density(p, false).greaterThan(0), () => {
              fineUntil.assign(t.add(stepAt(t, FINE_STEP).mul(FINE_RUN)))
              wasEmpty.assign(1)
              t.subAssign(coarse)
            }).Else(() => {
              t.addAssign(coarse)
            })
          }).Else(() => {
            const density = this.density(p, true).toVar()
            const fine = stepAt(t, FINE_STEP).toVar()
            const short = t.lessThan(shortUntil)
            If(density.greaterThan(0.001).and(wasEmpty.greaterThan(0.5)).and(short.not()), () => {
              shortUntil.assign(t.add(fine.mul(1.5)))
              t.subAssign(fine.mul(0.8))
            }).Else(() => {
              const dt = short.select(fine.mul(0.2), fine).toVar()
              If(density.greaterThan(0.001), () => {
                fineUntil.assign(t.add(fine.mul(FINE_RUN)))
                wasEmpty.assign(0)
                integrate(p, t, density, dt)
              }).Else(() => {
                wasEmpty.assign(1)
              })
              t.addAssign(dt)
            })
          })
        })
        // Aerial perspective: distant clouds dissolve into the sky colour.
        const meanDepth = depthSum.div(max(weightSum, 1e-4))
        const haze = exp(meanDepth.div(-48000))
        const alpha = transmittance.oneMinus()
        const hazed = mix(background.mul(alpha), light, haze)
        result.assign(background.mul(transmittance).add(hazed))
      })
    })
    return result
  }
}
