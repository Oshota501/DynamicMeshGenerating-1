/**
 * Example: a wall whose height map is edited. Every second a brush stroke is written into a rectangle
 * of the map with `patchHeightMap()` and applied with `setProfile()`; the edited area bulges out.
 * Click the wall to add a bump where you clicked.
 */
import { Raycaster, Vector2, Vector3 } from 'three/webgpu'
import { DynamicMeshGenerator, patchHeightMap, type HeightMap, type HeightProfile } from 'dynamic-mesh-generating'
import { installCapture } from './capture.js'
import { createExample, frozenTime, showMessage } from './common.js'

/** Wall width and height in scene units. */
const WALL: readonly [number, number] = [12, 5]
/** Height map resolution. */
const COLUMNS = 192
/** Height map resolution. */
const ROWS = 80

/** Flat starting map that covers the whole wall. */
const flatMap: HeightMap = {
  resolution: [COLUMNS, ROWS],
  origin: [-WALL[0] / 2, -WALL[1] / 2],
  size: [WALL[0], WALL[1]],
  samples: new Array<number>(COLUMNS * ROWS).fill(0),
}

/** The map as currently edited. */
let map: HeightMap = flatMap

/** A gentle ripple over the whole wall. */
const waves: HeightProfile['waves'] = [{ amplitude: 0.04, wavelength: 2.5, direction: [1, 0], speed: 0.4 }]

/**
 * Adds a round bump with a brush and returns the patched map.
 *
 * @param source - Map to edit.
 * @param column - Centre column of the brush.
 * @param row - Centre row of the brush.
 * @param radius - Brush radius in samples.
 * @param height - Peak height added in scene units.
 * @returns The new map.
 */
function brush(source: HeightMap, column: number, row: number, radius: number, height: number): HeightMap {
  const c0 = Math.max(0, Math.round(column - radius))
  const r0 = Math.max(0, Math.round(row - radius))
  const c1 = Math.min(COLUMNS - 1, Math.round(column + radius))
  const r1 = Math.min(ROWS - 1, Math.round(row + radius))
  const w = c1 - c0 + 1
  const h = r1 - r0 + 1
  const samples: number[] = []
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const d = Math.hypot(c - column, r - row) / radius
      const add = d < 1 ? height * 0.5 * (1 + Math.cos(Math.PI * d)) : 0
      samples.push((source.samples[r * COLUMNS + c] ?? 0) + add)
    }
  }
  return patchHeightMap(source, { start: [c0, r0], size: [w, h], samples })
}

/** Scripted strokes, as `[column, row, radius, height]`, that spell out an edit over time. */
const strokes: ReadonlyArray<readonly [number, number, number, number]> = [
  [40, 40, 18, 0.6],
  [96, 28, 14, -0.45],
  [96, 54, 12, 0.5],
  [148, 40, 20, 0.7],
  [124, 62, 10, 0.35],
  [68, 62, 10, -0.3],
]

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const { renderer, scene, camera } = await createExample(new Vector3(-3.2, 1.4, 10.5), new Vector3(0, 0, 0))
  const wall = new DynamicMeshGenerator({
    renderer,
    surface: { orientation: 'xy', size: WALL, segments: [192, 80] },
    profile: { waves, heightMap: map },
    color: 0x964b67,
  })
  wall.material.roughness = 0.55
  scene.add(wall)

  const fixed = frozenTime()
  const params = new URLSearchParams(location.search)
  const preset = Number(params.get('strokes') ?? (fixed === null ? 0 : strokes.length))
  for (const s of strokes.slice(0, preset)) map = brush(map, ...s)
  wall.setProfile({ waves, heightMap: map })

  let applied = preset
  installCapture(renderer, scene, camera, (t) => {
    // Rebuild the map with one stroke per elapsed second so captured frames show the edits appear.
    const done = Math.min(strokes.length, Math.max(0, Math.floor(t)))
    map = strokes.slice(0, done).reduce((m, s) => brush(m, ...s), flatMap)
    wall.setProfile({ waves, heightMap: map })
    wall.tick(t)
  })
  const raycaster = new Raycaster()
  renderer.domElement.addEventListener('pointerdown', (event) => {
    const ndc = new Vector2((event.clientX / innerWidth) * 2 - 1, -(event.clientY / innerHeight) * 2 + 1)
    raycaster.setFromCamera(ndc, camera)
    // The flat grid is a good enough proxy for picking: the GPU shape is not read back.
    const hit = raycaster.intersectObject(wall)[0]
    if (!hit) return
    const local = wall.worldToLocal(hit.point.clone())
    const column = ((local.x + WALL[0] / 2) / WALL[0]) * (COLUMNS - 1)
    const row = ((local.y + WALL[1] / 2) / WALL[1]) * (ROWS - 1)
    map = brush(map, column, row, 10, event.shiftKey ? -0.4 : 0.4)
    wall.setProfile({ waves, heightMap: map })
  })

  renderer.setAnimationLoop((timeMs) => {
    const t = fixed ?? timeMs / 1000
    // Replay one scripted stroke per second when animating.
    if (fixed === null && applied < strokes.length && t > applied + 1) {
      const stroke = strokes[applied]
      if (stroke) map = brush(map, ...stroke)
      applied += 1
      wall.setProfile({ waves, heightMap: map })
    }
    wall.tick(t)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
