/**
 * Aurora curtains as vertical height fields.
 *
 * An auroral curtain is a thin sheet of glowing gas hanging along the magnetic field. Each curtain
 * here is a `DynamicMeshGenerator` with `orientation: 'xy'`: `u` runs along the curtain, `v` up
 * it, and the height is the horizontal offset of the sheet. A height map holds the slow arc of the
 * curtain across the sky and its lean along the field lines; travelling waves fold it, and the GPU
 * regenerates the vertices and normals every frame.
 *
 * The shading follows from the geometry. A thin emitting sheet looks brighter where the line of
 * sight runs along it, because the light is collected over a longer path, roughly
 * `1 / |n · v|`. Folds seen edge-on therefore turn into the bright, sharp pleats of a real aurora
 * without being drawn separately. The height profile gives green oxygen light above a ragged lower
 * border, red-violet at the top and, where the rays are strongest, a pink fringe at the bottom.
 *
 * @packageDocumentation
 */
import { AdditiveBlending, DoubleSide, type WebGPURenderer } from 'three/webgpu'
import { Fn, abs, cameraPosition, dot, exp, float, max, mix, positionLocal, positionWorld, smoothstep, sqrt, vec2, vec3 } from 'three/tsl'
import { DynamicMeshGenerator, type Wave } from 'dynamic-mesh-generating'
import { valueNoise2, type TslNode } from '../grassland/tsl.js'
import { auroraStrength, clock, unit } from './lighting.js'

/** Geometry, motion and colour of one curtain. Lengths are in metres. */
export interface CurtainSpec {
  /** World x and z of the centre of the curtain mesh. */
  readonly center: readonly [x: number, z: number]
  /** Length along the curtain and vertical extent of the sheet. */
  readonly size: readonly [length: number, height: number]
  /** Altitude of the lower border. */
  readonly base: number
  /** Cells along and up the curtain. */
  readonly segments: readonly [along: number, up: number]
  /**
   * Horizontal offset toward the viewer (world +z) along the curtain, before the folds.
   *
   * @param u - Distance along the curtain from its centre.
   * @returns The offset in metres.
   */
  readonly arc: (u: number) => number
  /** How far the sheet leans toward the viewer per metre of height, following the field lines. */
  readonly lean: number
  /** Travelling folds, in the curtain's own `(u, v)` plane. */
  readonly folds: readonly Wave[]
  /** Overall emission. */
  readonly brightness: number
  /** Offsets the noise so that curtains do not share their rays. */
  readonly seed: number
}

/**
 * Interpolates control points `[u, value]` (sorted by `u`) with a Catmull-Rom spline, clamping
 * beyond the first and last point.
 *
 * @param points - Control points.
 * @param u - Where to evaluate.
 * @returns The interpolated value.
 */
export function spline(points: readonly (readonly [number, number])[], u: number): number {
  const n = points.length
  if (u <= points[0]![0]) return points[0]![1]
  if (u >= points[n - 1]![0]) return points[n - 1]![1]
  let i = 0
  while (points[i + 1]![0] < u) i++
  const p0 = points[Math.max(0, i - 1)]!
  const p1 = points[i]!
  const p2 = points[i + 1]!
  const p3 = points[Math.min(n - 1, i + 2)]!
  const t = (u - p1[0]) / (p2[0] - p1[0])
  // Tangents scaled to the local interval, which keeps unevenly spaced points smooth.
  const m1 = (p2[1] - p0[1]) / (p2[0] - p0[0]) * (p2[0] - p1[0])
  const m2 = (p3[1] - p1[1]) / (p3[0] - p1[0]) * (p2[0] - p1[0])
  const t2 = t * t
  const t3 = t2 * t
  return (2 * t3 - 3 * t2 + 1) * p1[1] + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2[1] + (t3 - t2) * m2
}

/** Plan view of the main arc: offset toward the viewer along the curtain, in metres. */
const MAIN_ARC: readonly (readonly [number, number])[] = [
  [-75000, -52000], [-45000, -24000], [-20000, -9000], [-5000, 0], [7000, 10500],
  [17000, 12500], [30000, 4000], [50000, -14000], [75000, -40000],
]

/** The bright arc that rises from behind the western peaks and passes high over the eastern sky. */
export const MAIN_CURTAIN: CurtainSpec = {
  center: [0, -30000],
  size: [150000, 12000],
  base: 9000,
  segments: [1500, 16],
  arc: u => spline(MAIN_ARC, u) + 1800 * Math.sin(u / 9000 + 1),
  lean: 0.2,
  folds: [
    { amplitude: 3800, wavelength: 21000, direction: [1, 0], speed: 420 },
    { amplitude: 1500, wavelength: 8300, direction: unit(0.992, 0.126), speed: -600, phase: 1.1 },
    { amplitude: 420, wavelength: 3500, direction: unit(0.97, 0.243), speed: 900, phase: 2.3 },
  ],
  brightness: 1,
  seed: 0,
}

/** A fainter, more distant band low over the northern horizon, behind the peaks. */
export const FAR_CURTAIN: CurtainSpec = {
  center: [-4000, -56000],
  size: [150000, 12000],
  base: 6500,
  segments: [1200, 12],
  arc: u => 7000 * Math.sin(u / 28000 + 2) - 0.0000025 * u * u,
  lean: 0.2,
  folds: [
    { amplitude: 2800, wavelength: 24000, direction: [1, 0], speed: -370 },
    { amplitude: 850, wavelength: 7000, direction: unit(0.99, 0.14), speed: 520, phase: 0.7 },
    { amplitude: 280, wavelength: 2400, direction: unit(0.98, -0.2), speed: -800, phase: 1.9 },
  ],
  brightness: 0.8,
  seed: 37,
}

/** Green emission of atomic oxygen at 557.7 nm, in linear RGB. */
const GREEN: TslNode = vec3(0.1, 1, 0.36)
/** Red emission of oxygen at 630 nm mixed with blue nitrogen bands at the top of the curtain. */
const VIOLET: TslNode = vec3(0.5, 0.08, 0.7)
/** Pink fringe of nitrogen emission along the lower border during strong activity. */
const PINK: TslNode = vec3(1, 0.1, 0.42)

/**
 * Builds one curtain mesh and its emissive material.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param spec - Curtain description.
 * @returns The curtain mesh. Call `tick(t)` every frame.
 */
export function createCurtain(renderer: WebGPURenderer, spec: CurtainSpec): DynamicMeshGenerator {
  const [length, height] = spec.size
  const columns = 769
  const samples: number[] = []
  for (const v of [-height / 2, height / 2]) {
    for (let i = 0; i < columns; i++) samples.push(spec.arc(-length / 2 + (i / (columns - 1)) * length) + spec.lean * v)
  }
  const curtain = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xy', size: [length, height], segments: [spec.segments[0], spec.segments[1]] },
    profile: {
      waves: spec.folds,
      heightMap: { resolution: [columns, 2], origin: [-length / 2, -height / 2], size: [length, height], samples },
    },
  })
  curtain.position.set(spec.center[0], spec.base + height / 2, spec.center[1])

  const material = curtain.material
  material.lights = false
  material.transparent = true
  material.blending = AdditiveBlending
  material.depthWrite = false
  material.side = DoubleSide
  material.colorNode = Fn(() => {
    const u = positionLocal.x.toVar()
    const v = positionLocal.y.toVar()
    // The curtain is neither rotated nor scaled, so its local normal is also the world normal.
    const normal = curtain.sampleHeight(u, v).normal
    const view = cameraPosition.sub(positionWorld).normalize()
    // Line of sight through a thin sheet: longer, and brighter, where the sheet is seen edge-on.
    const facing = abs(dot(normal, view))
    const path = float(1).div(sqrt(facing.mul(facing).add(0.16)))
    const y = v.div(height).add(0.5).toVar()
    const km = u.mul(0.001).toVar()
    const t = clock

    // Rays: fine vertical striations that slide along the curtain.
    const rays = valueNoise2(vec2(km.mul(2.3).add(t.mul(0.32)), spec.seed + 3.7)).mul(0.6)
      .add(valueNoise2(vec2(km.mul(7.9).sub(t.mul(0.7)), spec.seed + 9.1)).mul(0.4)).toVar()
    const ray = rays.pow(2).mul(0.9).add(0.55).toVar()
    // A lower border that rises and falls gently along the curtain, with a little fine raggedness.
    const edge = valueNoise2(vec2(km.mul(0.35).add(t.mul(0.03)), spec.seed + 1.3)).mul(0.05)
      .add(valueNoise2(vec2(km.mul(3.1).sub(t.mul(0.2)), spec.seed + 2.9)).mul(0.012)).add(0.02).toVar()
    const rise = smoothstep(edge.sub(0.014), edge.add(0.008), y)
    const above = max(y.sub(edge), 0)
    // A bright band just above the border, then a long glow in which the rays stand out more.
    const core = exp(above.div(-0.05)).mul(ray.sqrt())
    const glow = exp(above.mul(-4.2)).mul(mix(float(1), ray, smoothstep(0, 0.25, above)))
    const green = rise.mul(core.mul(1.1).add(glow.mul(0.8)))
    const violet = smoothstep(0.18, 0.55, y).mul(exp(abs(y.sub(0.6)).mul(-3.2))).mul(0.3)
    const pink = exp(y.sub(edge).add(0.009).div(0.017).pow(2).negate()).mul(smoothstep(0.4, 0.75, rays)).mul(1.5)

    // Envelope along the curtain: faded ends, patches, and a brightening that travels along it.
    const ends = smoothstep(-length / 2, -length / 2 + 25000, u).mul(smoothstep(length / 2, length / 2 - 25000, u))
    const patches = valueNoise2(vec2(km.mul(0.07).add(t.mul(0.012)), spec.seed + 5.5)).mul(0.75).add(0.25)
    const surgeAt = t.mul(1800).mod(length + 60000).sub(length / 2 + 30000)
    const surge = exp(u.sub(surgeAt).div(11000).pow(2).negate()).mul(1.3).add(1)
    const top = smoothstep(1, 0.78, y)

    const light = GREEN.mul(green).add(VIOLET.mul(violet)).add(PINK.mul(pink))
    return light.mul(path).mul(ends).mul(patches).mul(surge).mul(top).mul(auroraStrength).mul(0.19 * spec.brightness)
  })()
  return curtain
}

/**
 * Creates every curtain of the scene.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @returns The curtains, nearest first.
 */
export function createAurora(renderer: WebGPURenderer): DynamicMeshGenerator[] {
  return [createCurtain(renderer, MAIN_CURTAIN), createCurtain(renderer, FAR_CURTAIN)]
}
