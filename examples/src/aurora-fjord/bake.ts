/**
 * CPU helpers for static terrain: a height grid that becomes the {@link HeightMap} of a
 * `DynamicMeshGenerator`, and a light bake of that grid (soft moon shadows, sky visibility and
 * curvature) that the terrain shaders read from a small texture. The terrain never moves, so the
 * bake runs once at start-up instead of tracing shadows every frame.
 *
 * Free of the DOM and of WebGPU, so it can be unit tested.
 *
 * @packageDocumentation
 */
import type { HeightMap } from 'dynamic-mesh-generating'

/** Heights sampled on a regular grid in world coordinates. */
export interface HeightGrid {
  /** Number of samples along world x. */
  readonly columns: number
  /** Number of samples along world z. */
  readonly rows: number
  /** World x of the first column. */
  readonly x0: number
  /** World z of the first row. */
  readonly z0: number
  /** Distance between neighbouring samples in metres. */
  readonly spacing: number
  /** Row major heights in metres: `heights[row * columns + column]`. */
  readonly heights: Float32Array
}

/** A height field mesh footprint: centre and size in world metres, and its cell counts. */
export interface Footprint {
  /** World x of the centre of the mesh. */
  readonly x: number
  /** World z of the centre of the mesh. */
  readonly z: number
  /** Extent along world x and z. */
  readonly size: readonly [number, number]
  /** Cells along world x and z. */
  readonly segments: readonly [number, number]
}

/**
 * Samples a height function so that every vertex of the mesh lies at the centre of a map cell.
 * The bilinear gradient there is a central difference, which gives the mesh smooth normals.
 *
 * @param footprint - Placement and resolution of the mesh.
 * @param height - World height at a world point, in metres.
 * @returns The sampled grid, one sample wider than the mesh on every side.
 */
export function sampleFootprint(footprint: Footprint, height: (x: number, z: number) => number): HeightGrid {
  const [sx, sz] = footprint.size
  const [nx, nz] = footprint.segments
  const spacing = sx / nx
  if (Math.abs(sz / nz - spacing) > 1e-6 * spacing) throw new RangeError('footprint cells must be square')
  const columns = nx + 2
  const rows = nz + 2
  const x0 = footprint.x - sx / 2 - spacing / 2
  const z0 = footprint.z - sz / 2 - spacing / 2
  const heights = new Float32Array(columns * rows)
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < columns; i++) heights[j * columns + i] = height(x0 + i * spacing, z0 + j * spacing)
  }
  return { columns, rows, x0, z0, spacing, heights }
}

/**
 * Converts a grid to the height map of a mesh placed at the footprint centre.
 *
 * @param grid - Grid from {@link sampleFootprint}.
 * @param footprint - The same footprint; the map is expressed in the mesh's local coordinates.
 * @returns A height map for `DynamicMeshGenerator`'s profile.
 */
export function toHeightMap(grid: HeightGrid, footprint: Footprint): HeightMap {
  return {
    resolution: [grid.columns, grid.rows],
    origin: [grid.x0 - footprint.x, grid.z0 - footprint.z],
    size: [(grid.columns - 1) * grid.spacing, (grid.rows - 1) * grid.spacing],
    samples: Array.from(grid.heights),
  }
}

/**
 * Bilinearly interpolates the grid at a world point, clamping to the edge samples outside it.
 *
 * @param grid - The grid.
 * @param x - World x.
 * @param z - World z.
 * @returns Height in metres.
 */
export function sampleGrid(grid: HeightGrid, x: number, z: number): number {
  const fx = Math.min(Math.max((x - grid.x0) / grid.spacing, 0), grid.columns - 1.0001)
  const fz = Math.min(Math.max((z - grid.z0) / grid.spacing, 0), grid.rows - 1.0001)
  const i = Math.floor(fx)
  const j = Math.floor(fz)
  const u = fx - i
  const v = fz - j
  const h = grid.heights
  const k = j * grid.columns + i
  const a = h[k]! + (h[k + 1]! - h[k]!) * u
  const b = h[k + grid.columns]! + (h[k + grid.columns + 1]! - h[k + grid.columns]!) * u
  return a + (b - a) * v
}

/** A baked light texture and the world rectangle it covers. */
export interface LightBake {
  /** Texels along world x. */
  readonly width: number
  /** Texels along world z. */
  readonly height: number
  /**
   * RGBA bytes, row major from the first world z: red is moon visibility (1 lit, 0 in shadow),
   * green is the fraction of sky visible from the point, blue is curvature (0.5 flat, above 0.5
   * hollows that collect snow, below 0.5 crests and ridges), alpha is unused (255).
   */
  readonly data: Uint8Array
  /** World x and z of the outer edge of the first texel. */
  readonly origin: readonly [number, number]
  /** World extent covered by all texels along x and z. */
  readonly extent: readonly [number, number]
}

/** Options for {@link bakeLight}. */
export interface BakeOptions {
  /** Unit direction toward the light. Its y component must be positive. */
  readonly light: { readonly x: number; readonly y: number; readonly z: number }
  /** Grid samples per texel along each axis. Defaults to 2. */
  readonly stride?: number
  /** Furthest distance in metres a shadow ray looks for an occluder. */
  readonly shadowRange: number
  /** Penumbra sharpness: larger values give harder shadow edges. Defaults to 10. */
  readonly sharpness?: number
  /** Furthest distance in metres a sky visibility ray looks for a horizon. */
  readonly skyRange: number
  /** Distance in metres over which curvature is measured. */
  readonly curvatureRadius: number
  /** Curvature (1/m) that maps to the ends of the blue channel. */
  readonly curvatureScale: number
}

/**
 * Bakes soft shadows from a directional light, sky visibility and curvature for a height grid.
 *
 * Shadows march from each texel toward the light and keep the smallest ratio of clearance to
 * distance, the usual penumbra estimate for height fields. Sky visibility averages the horizon
 * elevation over twelve directions.
 *
 * @param grid - Heights to light.
 * @param options - Light direction and ranges.
 * @returns RGBA bytes and the world rectangle they cover.
 * @throws RangeError when the light points below the horizon.
 */
export function bakeLight(grid: HeightGrid, options: BakeOptions): LightBake {
  const { light, shadowRange, skyRange, curvatureRadius, curvatureScale } = options
  const stride = options.stride ?? 2
  const sharpness = options.sharpness ?? 10
  const flat = Math.hypot(light.x, light.z)
  if (!(light.y > 0) || flat === 0) throw new RangeError('the light must be above the horizon and not at the zenith')
  const dx = light.x / flat
  const dz = light.z / flat
  const rise = light.y / flat
  const width = Math.floor((grid.columns - 1) / stride) + 1
  const height = Math.floor((grid.rows - 1) / stride) + 1
  const texel = grid.spacing * stride
  let top = -Infinity
  for (const h of grid.heights) top = Math.max(top, h)
  const xMax = grid.x0 + (grid.columns - 1) * grid.spacing
  const zMax = grid.z0 + (grid.rows - 1) * grid.spacing
  const directions = Array.from({ length: 12 }, (_, k) => [Math.cos(k * Math.PI / 6), Math.sin(k * Math.PI / 6)] as const)
  const data = new Uint8Array(width * height * 4)
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const x = grid.x0 + i * texel
      const z = grid.z0 + j * texel
      const h0 = sampleGrid(grid, x, z)

      // Soft shadow toward the light.
      let lit = 1
      for (let t = grid.spacing * 0.75; t < shadowRange;) {
        const px = x + dx * t
        const pz = z + dz * t
        if (px < grid.x0 || px > xMax || pz < grid.z0 || pz > zMax) break
        const ray = h0 + 0.5 + t * rise
        if (ray > top) break
        lit = Math.min(lit, sharpness * (ray - sampleGrid(grid, px, pz)) / t)
        if (lit <= 0) break
        t += Math.max(grid.spacing * 0.6, t * 0.035)
      }
      lit = Math.max(0, lit)
      lit = lit * lit * (3 - 2 * lit)

      // Sky visibility: one minus the mean sine of the horizon elevation.
      let occlusion = 0
      for (const [cx, cz] of directions) {
        let steepest = 0
        for (let t = grid.spacing * 1.5; t < skyRange; t *= 1.6) {
          steepest = Math.max(steepest, (sampleGrid(grid, x + cx * t, z + cz * t) - h0) / t)
        }
        occlusion += steepest / Math.hypot(1, steepest)
      }
      const sky = 1 - occlusion / directions.length

      // Curvature: the discrete Laplacian over the given radius. Positive in hollows.
      const r = curvatureRadius
      const laplacian = (sampleGrid(grid, x + r, z) + sampleGrid(grid, x - r, z) +
        sampleGrid(grid, x, z + r) + sampleGrid(grid, x, z - r) - 4 * h0) / (r * r)
      const curvature = 0.5 + 0.5 * Math.max(-1, Math.min(1, laplacian / curvatureScale))

      const k = (j * width + i) * 4
      data[k] = Math.round(lit * 255)
      data[k + 1] = Math.round(Math.max(0, Math.min(1, sky)) * 255)
      data[k + 2] = Math.round(curvature * 255)
      data[k + 3] = 255
    }
  }
  return {
    width,
    height,
    data,
    origin: [grid.x0 - texel / 2, grid.z0 - texel / 2],
    extent: [width * texel, height * texel],
  }
}
