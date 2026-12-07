/**
 * Example: a Schwarzschild black hole with a thin accretion disk.
 *
 * The disk gas is a `DynamicMeshGenerator` height field: the GPU regenerates its relief every frame
 * and the relief is drawn from above into a density texture. A full screen shader then follows each
 * pixel's light ray backwards through curved space, so the disk, the shadow of the event horizon
 * and the stars behind the hole all appear where bent light puts them.
 *
 * URL options (parsed and validated by `parseBlackHoleOptions` in `blackhole/options.ts`):
 * - `?t=2` freezes the time.
 * - `?sky=grid` shows a reference grid instead of stars.
 * - `?doppler=0` turns off the Doppler shift of the gas.
 * - `?elevation=8&distance=28` place the camera: degrees above the disk plane, clamped to -89 to 89,
 *   and distance in Schwarzschild radii, clamped to 6 to 80 (the orbit controls' limits).
 * - `?quality=low|medium|high` picks a preset: 1, 4 or 16 rays per CSS pixel, from the renderer's
 *   pixel ratio (1, the screen's up to 2, or 2) and the rays per pixel (`ss` 1, screen dependent, 2).
 *   The default is `medium`. The selector at the top right reloads the page with another preset.
 * - `?ss=2` traces 2 × 2 rays per pixel, `?ss=1` one ray, overriding the preset. Only 1 and 2 are
 *   accepted; without it the preset decides (for `medium`: 2 on standard screens, 1 on high density screens).
 *
 * A value that is not a finite number (or, for `ss`, not 1 or 2, for `quality`, not a preset) is replaced by the default, a
 * value outside its range is clamped, and a small notice on the page lists every correction.
 */
import { Color, Vector3 } from 'three/webgpu'
import { AccretionDisk, BlackHoleView, MAX_DISTANCE, MIN_DISTANCE, parseBlackHoleOptions } from './blackhole/index.js'
import { installCapture } from './capture.js'
import { createExample, frozenTime, installQualitySelect, showMessage } from './common.js'

/**
 * Lists corrected URL options in the small notice at the bottom of the page, without covering the
 * view, and logs them to the console. Clicking the notice hides it.
 *
 * @param warnings - One message per corrected option; nothing is shown when empty.
 */
function showOptionWarnings(warnings: readonly string[]): void {
  if (warnings.length === 0) return
  for (const warning of warnings) console.warn(`[blackhole] ${warning}`)
  const el = document.getElementById('notice')
  if (!el) return
  el.textContent = warnings.join('\n')
  el.title = 'Click to hide'
  el.addEventListener('click', () => {
    el.hidden = true
  })
  el.hidden = false
}

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const params = new URLSearchParams(location.search)
  const options = parseBlackHoleOptions(params, window.devicePixelRatio)
  showOptionWarnings(options.warnings)
  // By default the camera is 8° above the disk plane, 28 r_s from the hole.
  const elevation = (options.elevationDeg * Math.PI) / 180
  const start = new Vector3(0, Math.sin(elevation), Math.cos(elevation)).multiplyScalar(options.distance)
  const { renderer, scene, camera, controls } = await createExample(start)
  // The quality preset sets the drawn pixels per CSS pixel; `ss` (or the preset) the rays per pixel.
  renderer.setPixelRatio(options.pixelRatio)
  installQualitySelect(document.getElementById('quality'), options.quality)
  scene.clear()
  scene.background = new Color(0x000000)
  camera.fov = 36
  camera.updateProjectionMatrix()
  controls.enablePan = false
  controls.enableDamping = true
  // Stay well outside the photon sphere (1.5 r_s); the shader assumes a static observer outside it.
  controls.minDistance = MIN_DISTANCE
  controls.maxDistance = MAX_DISTANCE

  const disk = new AccretionDisk(renderer)
  const view = new BlackHoleView({ disk, samplesPerAxis: options.samplesPerAxis })
  view.grid.value = options.grid
  view.doppler.value = options.doppler ? 1 : 0
  scene.add(view.mesh)

  const fixed = frozenTime()
  /**
   * Sets the shader time and regenerates the disk for it.
   *
   * @param t - Time in seconds.
   */
  const update = (t: number): void => {
    view.time.value = t
    disk.update(t)
  }
  installCapture(renderer, scene, camera, update)
  // Screenshots render on demand; an animation loop would compete with them for the (software) GPU.
  if (params.has('capture')) return
  renderer.setAnimationLoop((timeMs) => {
    controls.update()
    update(fixed ?? timeMs / 1000)
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
