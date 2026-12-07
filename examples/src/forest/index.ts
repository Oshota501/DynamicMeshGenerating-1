/**
 * Example: a forest swaying in the wind. Thousands of trees of two species stand on a terrain made
 * by `DynamicMeshGenerator`. `DynamicInstances` keeps every tree's pose and sway state on the GPU;
 * four `DynamicInstanceBatch` meshes (species × level of detail) draw them, one draw call each per
 * render pass. The overlay shows the numbers needed to compare performance: tree count, levels of
 * detail, shadows, resolution, frame time and GPU.
 *
 * URL options: `?trees=12000`, `?lod=60` (metres), `?shadows=0|1`, `?shadowmap=1024|2048|4096`,
 * `?wind=1`, `?t=8` (frozen time), `?capture` (screenshots).
 */
import { DirectionalLight, Fog, HemisphereLight, Vector2, Vector3 } from 'three/webgpu'
import { color, mix, positionWorldDirection, smoothstep } from 'three/tsl'
import { installCapture } from '../capture.js'
import { createExample, frozenTime, showMessage } from '../common.js'
import { DrawCallCounter, describePasses, type PassDrawCalls } from '../draw-calls.js'
import { parseForestSettings } from './options.js'
import { createTerrain } from './terrain.js'
import { createForest } from './trees.js'

/** Fixed simulation step used to replay the wind for frozen times and captures, in seconds. */
const REPLAY_STEP = 1 / 30

/**
 * Formats an integer with thin thousands separators.
 *
 * @param n - The number.
 * @returns The text.
 */
function format(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const settings = parseForestSettings(location.search)
  const counter = new DrawCallCounter()
  const { renderer, scene, camera, controls } = await createExample(new Vector3(46, 13, 122), new Vector3(2, 7, 36))
  camera.far = 1200
  camera.updateProjectionMatrix()
  controls.maxPolarAngle = Math.PI * 0.49

  // Sky, haze and light.
  scene.remove(...scene.children.filter((c) => c instanceof HemisphereLight || c instanceof DirectionalLight))
  const horizon = 0xc9d8e2
  scene.backgroundNode = mix(color(horizon), color(0x5d8fc4), smoothstep(-0.05, 0.45, positionWorldDirection.y))
  scene.fog = new Fog(horizon, 140, 520)
  scene.add(new HemisphereLight(0xdbe9f5, 0x3a3a26, 1.25))
  const sun = new DirectionalLight(0xfff1dc, 3.2)
  const sunOffset = new Vector3(-120, 150, 70)
  scene.add(sun, sun.target)
  if (settings.shadows) {
    renderer.shadowMap.enabled = true
    sun.castShadow = true
    sun.shadow.mapSize.set(settings.shadowMapSize, settings.shadowMapSize)
    const half = 95
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 10, far: 520 })
    sun.shadow.camera.updateProjectionMatrix()
    sun.shadow.bias = -0.0006
    sun.shadow.normalBias = 0.4
  }

  const terrain = createTerrain(renderer)
  scene.add(terrain)
  terrain.tick(0)
  const forest = createForest(renderer, terrain, settings.trees, settings.lodDistance, settings.wind)
  for (const { batch } of forest.batches) {
    scene.add(batch)
    if (!settings.shadows) batch.castShadow = false
  }

  /** Keeps the shadow map centred on what the camera looks at. */
  const followSun = (): void => {
    const target = controls.target
    sun.target.position.set(target.x, 0, target.z)
    sun.position.copy(sun.target.position).add(sunOffset)
  }

  /**
   * Shows the forest at a fixed time: the wind state is replayed from rest with a fixed step.
   *
   * @param t - Time in seconds.
   */
  const showAt = (t: number): void => {
    forest.trees.reset()
    const steps = Math.max(1, Math.round(t / REPLAY_STEP))
    for (let k = 0; k <= steps; k++) forest.trees.update((k * t) / steps)
    followSun()
    forest.trees.select(camera)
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
  const counts = forest.batches.map(() => 0)
  let frames = 0
  let frameTimeSum = 0
  let averageMs = 0
  let lastStats = performance.now()
  let passes: readonly PassDrawCalls[] = []
  if (settings.warnings.length) showMessage(settings.warnings.join('\n'))

  /** Refreshes the overlay text. */
  const updateOverlay = (): void => {
    if (!overlay) return
    const size = renderer.getDrawingBufferSize(new Vector2())
    const lines = [
      `trees ${format(forest.placement.count)} (conifers ${format(forest.placement.perSpecies[0])}, broadleaves ${format(forest.placement.perSpecies[1])})`,
      `LOD: detailed < ${settings.lodDistance} m · drawn ${forest.batches.map(({ name }, i) => `${name} ${format(counts[i] ?? 0)}`).join(', ')}`,
      `draw calls per pass: ${describePasses(passes)}`,
      `shadows ${settings.shadows ? `on, ${settings.shadowMapSize}²` : 'off'} · ${size.x}×${size.y} px · ${averageMs.toFixed(1)} ms/frame (${averageMs > 0 ? (1000 / averageMs).toFixed(0) : '–'} fps)`,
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
      const t = now / 1000
      followSun()
      forest.trees.tick(t, camera)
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
      Promise.all(forest.batches.map(({ batch }) => batch.readInstanceCount()))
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
