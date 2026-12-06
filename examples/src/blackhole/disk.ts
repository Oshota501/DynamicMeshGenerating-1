/**
 * The accretion disk surface: a `DynamicMeshGenerator` height field whose relief is the gas density.
 * Each frame the GPU moves its vertices, and the mesh is drawn from straight above into a texture
 * that the ray tracer reads wherever bent light crosses the disk plane. Each texel stores the height
 * that `DynamicMeshGenerator.sampleHeight()` reads in the fragment shader.
 *
 * @packageDocumentation
 */

import * as TSL from 'three/tsl'
import { HalfFloatType, LinearFilter, OrthographicCamera, RenderTarget, Scene, type WebGPURenderer } from 'three/webgpu'
import { DynamicMeshGenerator, type HeightMap, type HeightProfile } from 'dynamic-mesh-generating'
import { ISCO_RADIUS } from './physics.js'
import { rotateY, type TslNode } from './shading.js'

/** TSL builders, untyped (see {@link TslNode}). */
const { abs, clamp, float, fract, positionLocal, texture, vec2, vec4 } = TSL as TslNode

/** Inner edge of the disk in `r_s`: the innermost stable circular orbit. */
export const DISK_INNER_RADIUS = ISCO_RADIUS

/** Outer edge of the disk in `r_s`. */
export const DISK_OUTER_RADIUS = 12

/** Largest height of the relief in `r_s`; the density texture maps `[-H, H]` to `[0, 1]`. */
const RELIEF = 0.5

/** Seconds of animation per `r_s / c` of simulated time: sets how fast the gas orbits on screen. */
export const TIME_SCALE = 6

/** Seconds after which the density pattern is re-sampled, so Keplerian shear never winds it up too tightly. */
const FLOW_PERIOD = 5

/**
 * Small deterministic random generator (mulberry32).
 *
 * @param seed - 32 bit seed.
 * @returns A function returning numbers in `[0, 1)`.
 */
function random(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Smooth value noise: random values on a `cells × cells` lattice, blended with smoothstep weights.
 *
 * @param cells - Lattice cells per side.
 * @param next - Random generator.
 * @returns A function of `(s, t)` in `[0, 1]²` returning values in `[-1, 1]`.
 */
function valueNoise(cells: number, next: () => number): (s: number, t: number) => number {
  const lattice = Array.from({ length: (cells + 1) * (cells + 1) }, () => next() * 2 - 1)
  const at = (i: number, j: number): number => lattice[j * (cells + 1) + i] as number
  return (s, t) => {
    const x = s * cells
    const y = t * cells
    const i = Math.min(Math.floor(x), cells - 1)
    const j = Math.min(Math.floor(y), cells - 1)
    const fx = x - i
    const fy = y - j
    const wx = fx * fx * (3 - 2 * fx)
    const wy = fy * fy * (3 - 2 * fy)
    const top = at(i, j) * (1 - wx) + at(i + 1, j) * wx
    const bottom = at(i, j + 1) * (1 - wx) + at(i + 1, j + 1) * wx
    return top * (1 - wy) + bottom * wy
  }
}

/**
 * Builds the static part of the gas density: clumpy noise plus faint concentric rings.
 *
 * @param resolution - Samples per side.
 * @returns A height map covering the disk, in `[-RELIEF, RELIEF]`.
 */
function densityMap(resolution: number): HeightMap {
  const next = random(20261206)
  const octaves = [8, 17, 35, 70].map((cells, k) => ({ noise: valueNoise(cells, next), weight: 0.55 ** k }))
  const total = octaves.reduce((sum, o) => sum + o.weight, 0)
  const size = 2 * DISK_OUTER_RADIUS
  const samples: number[] = []
  for (let row = 0; row < resolution; row++) {
    for (let col = 0; col < resolution; col++) {
      const s = col / (resolution - 1)
      const t = row / (resolution - 1)
      const r = Math.hypot(s * size - DISK_OUTER_RADIUS, t * size - DISK_OUTER_RADIUS)
      const clumps = octaves.reduce((sum, o) => sum + o.weight * o.noise(s, t), 0) / total
      const rings = 0.35 * Math.sin(r * 5.3 + 2.1 * Math.sin(r * 1.7)) + 0.2 * Math.sin(r * 13.1)
      samples.push(RELIEF * Math.max(-1, Math.min(1, 0.85 * clumps * 1.8 + rings * 0.45)))
    }
  }
  return {
    resolution: [resolution, resolution],
    origin: [-DISK_OUTER_RADIUS, -DISK_OUTER_RADIUS],
    size: [size, size],
    samples,
  }
}

/** Gas density as a height profile: the static map plus slow travelling ripples that keep it alive. */
function diskProfile(): HeightProfile {
  return {
    heightMap: densityMap(160),
    waves: [
      { amplitude: 0.06, wavelength: 1.9, direction: [0.8, 0.6], speed: 0.25 },
      { amplitude: 0.05, wavelength: 1.3, direction: [-0.6, 0.8], speed: 0.2, phase: 1.1 },
      { amplitude: 0.04, wavelength: 0.8, direction: [0.28, -0.96], speed: 0.15, phase: 2.3 },
    ],
  }
}

/**
 * Accretion disk gas, generated with the library and baked into a top-down density texture each frame.
 */
export class AccretionDisk {
  /** The library mesh: a fixed `xz` grid whose height is the gas density. */
  readonly surface: DynamicMeshGenerator
  /** Top-down density texture; red holds the relief height in `r_s`. */
  readonly target: RenderTarget
  /** Renderer shared with the main view. */
  private readonly renderer: WebGPURenderer
  /** Scene holding only {@link surface}. */
  private readonly scene = new Scene()
  /** Orthographic camera looking straight down at the disk. */
  private readonly camera: OrthographicCamera

  /**
   * Creates the height field mesh, its render target and the top-down camera.
   *
   * @param renderer - Renderer initialised with `await renderer.init()`.
   * @param resolution - Texture size in texels per side.
   */
  constructor(renderer: WebGPURenderer, resolution = 1024) {
    this.renderer = renderer
    const size = 2 * DISK_OUTER_RADIUS
    this.surface = new DynamicMeshGenerator({
      renderer,
      surface: { orientation: 'xz', size: [size, size], segments: [256, 256] },
      profile: diskProfile(),
    })
    // Each texel stores the library's height at its point of the disk plane: `sampleHeight()` evaluates
    // the same waves, map and time as the generated vertices, directly in this fragment shader.
    const { height } = this.surface.sampleHeight(positionLocal.x, positionLocal.z)
    this.surface.material.fragmentNode = vec4(height, 0, 0, 1)
    this.scene.add(this.surface)

    this.target = new RenderTarget(resolution, resolution, {
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: false,
    })
    // Looking down -Y with -Z up, so the image's x is world x and its y is world -z.
    this.camera = new OrthographicCamera(-DISK_OUTER_RADIUS, DISK_OUTER_RADIUS, DISK_OUTER_RADIUS, -DISK_OUTER_RADIUS, 0.1, 10)
    this.camera.position.set(0, 5, 0)
    this.camera.up.set(0, 0, -1)
    this.camera.lookAt(0, 0, 0)
  }

  /**
   * Regenerates the mesh for a time and redraws the density texture. Restores the render target
   * that was active before the call.
   *
   * @param timeSeconds - Animation time in seconds.
   */
  update(timeSeconds: number): void {
    this.surface.tick(timeSeconds)
    const previous = this.renderer.getRenderTarget()
    this.renderer.setRenderTarget(this.target)
    this.renderer.render(this.scene, this.camera)
    this.renderer.setRenderTarget(previous)
  }

  /**
   * TSL expression for the gas density at a disk point, moved along circular Keplerian orbits.
   * Two copies of the texture, rotated by `Ω(r) τ` for staggered times `τ`, are cross faded
   * (a flow map), so the pattern shears into streaks without winding up forever.
   *
   * @param xz - TSL vec2 point on the disk plane in `r_s`.
   * @param omega - TSL float orbital angular velocity at that radius in radians per `r_s / c`.
   * @param time - TSL float animation time in seconds.
   * @returns TSL float density in `[0, 1]`.
   */
  density(xz: TslNode, omega: TslNode, time: TslNode): TslNode {
    const phase = fract(time.div(FLOW_PERIOD)).toVar()
    const weight = float(1).sub(abs(phase.mul(2).sub(1)))
    const spin = omega.mul(TIME_SCALE * FLOW_PERIOD)
    /**
     * Reads the texture for one copy of the pattern.
     *
     * @param angle - Angle the gas has turned through since this copy was laid down.
     * @returns The relief height at the original position of the gas.
     */
    const sample = (angle: TslNode): TslNode => {
      // Undo the rotation to find where the gas was when the texture pattern was laid down.
      const p = rotateY(xz, angle.negate())
      const uv = vec2(p.x, p.y.negate()).div(2 * DISK_OUTER_RADIUS).add(0.5)
      return texture(this.target.texture, uv).level(0).r
    }
    const a = sample(spin.mul(phase))
    const b = sample(spin.mul(fract(phase.add(0.5))))
    const height = a.mul(weight).add(b.mul(float(1).sub(weight)))
    return clamp(height.div(2 * RELIEF).add(0.5), 0, 1)
  }

  /** Frees the mesh and the render target. */
  dispose(): void {
    this.surface.dispose()
    this.target.dispose()
  }
}
