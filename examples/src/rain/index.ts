/**
 * Example: rain. Thousands of drops with different fall speeds are updated in parallel on the GPU
 * by `DynamicInstances` and drawn by two `DynamicInstanceBatch` meshes: near drops as spheres, far
 * drops as thin streaks. Gravity is weak, so everything falls slowly enough to follow by eye.
 *
 * In front of the camera, scripted pairs show a fast drop catching up with a slow one. While they
 * merge, the two instances are hidden and a small `DynamicMeshGenerator.fromSdf()` mesh, placed only
 * around the pair, triangulates the two spheres joined with a `smoothUnion`. When the merged drop is
 * round, an instance takes over again and it falls out of the picture.
 *
 * URL options: `?drops=20000`, `?near=7` (sphere/streak switch distance), `?wind=1`, `?t=8`
 * (frozen time), `?capture` (screenshots).
 */
import {
  BackSide,
  DirectionalLight,
  Fog,
  HemisphereLight,
  Mesh,
  MeshBasicNodeMaterial,
  PMREMGenerator,
  Scene,
  SphereGeometry,
  Vector2,
  Vector3,
  type MeshStandardNodeMaterial,
  type Node,
} from 'three/webgpu'
import { color, dot, exp, mix, normalize, positionWorld, positionWorldDirection, smoothstep, vec3 } from 'three/tsl'
import { DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { installCapture } from '../capture.js'
import { createExample, frozenTime, showMessage } from '../common.js'
import { DrawCallCounter, describePasses, type PassDrawCalls } from '../draw-calls.js'
import { applyWaterLook, createRain } from './drops.js'
import { parseRainSettings } from './options.js'
import {
  CONTACT_TIME,
  FAST_DROP,
  GRAVITY,
  HERO_PAIRS,
  LOOP,
  MERGE_BOUNDS,
  MERGE_CELLS,
  SLOW_DROP,
  mergeField,
  pairState,
  type PairState,
} from './script.js'
import { CAMERA_Z } from './volume.js'

/** Fixed simulation step used to replay the rain for frozen times and captures, in seconds. */
const REPLAY_STEP = 1 / 30

/** Blurred lights behind the rain: direction `x, y` (towards `-z`), colour, size and strength. */
const LIGHTS: readonly (readonly [x: number, y: number, hex: number, size: number, strength: number])[] = [
  [-0.62, -0.16, 0xffb35c, 0.05, 1.3],
  [-0.34, -0.1, 0xffd08a, 0.035, 1.0],
  [0.1, -0.21, 0xff9f4a, 0.06, 0.9],
  [0.44, -0.08, 0xcfe3ff, 0.04, 1.1],
  [0.8, -0.18, 0xffc070, 0.05, 1.2],
  [0.24, 0.09, 0x9fc4ff, 0.03, 0.6],
  [-0.1, -0.4, 0x56606c, 0.45, 0.6],
]

/**
 * A rainy night sky with blurred street lights, as a function of the view direction.
 *
 * @param direction - Direction node, need not be normalised.
 * @returns Linear colour node.
 */
function nightSky(direction: Node<'vec3'>): Node<'vec3'> {
  const d = normalize(direction)
  let sky: Node<'vec3'> = mix(color(0x485562), color(0x111923), smoothstep(-0.3, 0.55, d.y))
  for (const [x, y, hex, size, strength] of LIGHTS) {
    const c = new Vector3(x, y, -1).normalize()
    const offset = d.sub(vec3(c.x, c.y, c.z))
    sky = sky.add(color(hex).mul(exp(dot(offset, offset).negate().div(size * size)).mul(strength)))
  }
  return sky
}

/**
 * Formats an integer with thousands separators.
 *
 * @param n - The number.
 * @returns The text.
 */
function format(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const settings = parseRainSettings(location.search)
  const counter = new DrawCallCounter()
  const { renderer, scene, camera, controls } = await createExample(new Vector3(0, 0.02, CAMERA_Z), new Vector3(0, -0.05, 0))
  camera.fov = 40
  camera.far = 120
  camera.updateProjectionMatrix()
  // The rain volume follows the view; keep the camera roughly where it is.
  Object.assign(controls, {
    enablePan: false,
    minDistance: 2,
    maxDistance: 6,
    minAzimuthAngle: -0.35,
    maxAzimuthAngle: 0.35,
    minPolarAngle: Math.PI / 2 - 0.3,
    maxPolarAngle: Math.PI / 2 + 0.3,
  })

  // Night sky, haze, light and an environment map for the reflections on the drops.
  scene.remove(...scene.children.filter((c) => c instanceof HemisphereLight || c instanceof DirectionalLight))
  scene.backgroundNode = nightSky(positionWorldDirection)
  scene.fog = new Fog(0x27313c, 6, 40)
  scene.add(new HemisphereLight(0x8a9bb0, 0x161c24, 0.7))
  const key = new DirectionalLight(0xffe2c0, 1.4)
  key.position.set(3, 4, 5)
  const back = new DirectionalLight(0x9fc0ff, 1.2)
  back.position.set(-2, 3, -6)
  scene.add(key, back)
  const environment = new Scene()
  const skyMaterial = new MeshBasicNodeMaterial({ side: BackSide })
  skyMaterial.colorNode = nightSky(positionWorld)
  environment.add(new Mesh(new SphereGeometry(10, 48, 24), skyMaterial))
  scene.environment = new PMREMGenerator(renderer).fromScene(environment, 0.02).texture

  const rain = createRain(renderer, settings.drops, settings.nearDistance, settings.wind)
  scene.add(rain.spheres, rain.streaks)

  // The local mesh: only the box around a merging pair is triangulated.
  const local = DynamicMeshGenerator.fromSdf({
    renderer,
    field: mergeField(pairState(HERO_PAIRS[0]!, CONTACT_TIME)),
    bounds: MERGE_BOUNDS,
    cells: MERGE_CELLS,
  })
  local.name = 'merge (local SDF mesh)'
  applyWaterLook(local.material as MeshStandardNodeMaterial)
  local.visible = false
  scene.add(local)
  let merging: { pair: number; state: PairState } | null = null

  /**
   * Moves the scripted drops to time `t` and, if a pair is merging, updates the local mesh.
   *
   * @param t - Time in seconds.
   */
  const applyScript = (t: number): void => {
    merging = null
    HERO_PAIRS.forEach((pair, k) => {
      const state = pairState(pair, t)
      rain.setPair(k, state)
      if (state.phase === 'merging') merging = { pair: k, state }
    })
    const current = merging as { pair: number; state: PairState } | null
    local.visible = current !== null
    if (current) {
      local.position.set(...current.state.centre)
      local.setField(mergeField(current.state))
      local.tick(t)
    }
  }

  /**
   * Shows the rain at a fixed time: the drops are replayed from the start with a fixed step.
   *
   * @param t - Time in seconds.
   */
  const showAt = (t: number): void => {
    rain.drops.reset()
    const steps = Math.max(1, Math.round(t / REPLAY_STEP))
    for (let k = 0; k <= steps; k++) rain.drops.update((k * t) / steps)
    applyScript(t)
    rain.drops.select(camera)
  }
  installCapture(renderer, scene, camera, showAt)
  const fixed = frozenTime()
  if (fixed !== null) showAt(fixed)

  // Overlay with the numbers that matter when comparing performance.
  const overlay = document.getElementById('stats')
  const gpuApi = (navigator as unknown as { gpu?: { requestAdapter(): Promise<unknown> } }).gpu
  const adapter = await gpuApi?.requestAdapter()
  const info = (adapter as { info?: { vendor?: string; architecture?: string; description?: string } } | null | undefined)?.info
  const gpu = [info?.vendor, info?.architecture, info?.description].filter(Boolean).join(' / ') || 'unknown'
  const counts = [0, 0]
  let frames = 0
  let frameTimeSum = 0
  let averageMs = 0
  let lastStats = performance.now()
  let passes: readonly PassDrawCalls[] = []
  let shownTime = fixed ?? 0
  if (settings.warnings.length) showMessage(settings.warnings.join('\n'))

  /** Refreshes the overlay text. */
  const updateOverlay = (): void => {
    if (!overlay) return
    const size = renderer.getDrawingBufferSize(new Vector2())
    const current = merging as { pair: number; state: PairState } | null
    const next = Math.min(...HERO_PAIRS.map((p) => (((CONTACT_TIME - pairState(p, shownTime).local) % LOOP) + LOOP) % LOOP))
    const lines = [
      `drops ${format(rain.background + HERO_PAIRS.length * 2)} (${format(rain.background)} rain + ${HERO_PAIRS.length} scripted pairs) · gravity ${GRAVITY} u/s² · fall speeds 0.3–${FAST_DROP.speed} u/s`,
      `LOD: spheres < ${settings.nearDistance} u, streaks beyond · drawn: spheres ${format(counts[0] ?? 0)}, streaks ${format(counts[1] ?? 0)}`,
      current
        ? `merge: pair ${current.pair + 1} at ${Math.round(current.state.progress * 100)} % · local SDF mesh ${MERGE_CELLS.join('×')} cells around the pair (drops r ${FAST_DROP.radius} + ${SLOW_DROP.radius})`
        : `merge: next in ${next.toFixed(1)} s · the two drops are instances until then`,
      `draw calls per pass: ${describePasses(passes, local.visible ? { count: 1, label: 'local SDF mesh' } : undefined)}`,
      `${size.x}×${size.y} px · ${averageMs.toFixed(1)} ms/frame (${averageMs > 0 ? (1000 / averageMs).toFixed(0) : '–'} fps)`,
      `GPU ${gpu}`,
    ]
    overlay.textContent = lines.join('\n')
  }

  // Captures render their own frames; a running loop would compete with them.
  if (new URLSearchParams(location.search).has('capture')) return
  let last = performance.now()
  let reading = false
  renderer.setAnimationLoop(() => {
    const now = performance.now()
    if (fixed === null) {
      shownTime = now / 1000
      applyScript(shownTime)
      rain.drops.tick(shownTime, camera)
    }
    counter.begin()
    renderer.render(scene, camera)
    passes = counter.end()
    frames += 1
    frameTimeSum += now - last
    last = now
    if (now - lastStats > 500 && !reading) {
      averageMs = frameTimeSum / frames
      frames = 0
      frameTimeSum = 0
      lastStats = now
      // Instance counts are read back for this overlay only; drawing never waits for the CPU.
      reading = true
      Promise.all([rain.spheres.readInstanceCount(), rain.streaks.readInstanceCount()])
        .then((values) => values.forEach((v, i) => (counts[i] = v)))
        .finally(() => {
          updateOverlay()
          reading = false
        })
    }
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
