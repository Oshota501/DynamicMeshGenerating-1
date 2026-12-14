/**
 * Aurora Fjord. An arctic night over a fjord: aurora curtains generated as vertical height fields
 * fold and drift over snow-covered peaks, red fishing cabins glow at the water's edge, and a GPU
 * wave mesh carries the reflection of it all.
 *
 * Every `DynamicMeshGenerator` of the scene, and what it does:
 *
 * | Mesh | Kind | Updated |
 * | --- | --- | --- |
 * | Two aurora curtains | `xy` height field: arc in the height map, folds as travelling waves | every frame |
 * | Fjord, fine and coarse | `xz` height field: four waves in world-aligned phases | every frame |
 * | Mountains, bank, islets | `xz` height field from a CPU height map | once |
 * | Boulders | `fromSdf()`: blocks and spheres joined with `smoothUnion` | once |
 *
 * Frame order: the curtains and the fjord are ticked, the reflection is drawn from the mirrored
 * camera, and the render pipeline draws the scene, adds bloom and applies the ACES tone mapping.
 *
 * @packageDocumentation
 */
import { ACESFilmicToneMapping, RenderPipeline, SRGBColorSpace, Vector2, Vector3 } from 'three/webgpu'
import { Fn, length, pass, renderOutput, screenCoordinate, screenUV, smoothstep, vec2, vec4 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { createExample, frozenTime, showMessage } from '../common.js'
import { hash12 } from '../grassland/tsl.js'
import { createAurora } from './aurora.js'
import { createCabins } from './cabins.js'
import { installCapture } from './capture.js'
import { createFjord } from './fjord.js'
import { auroraStrength, clock } from './lighting.js'
import { createMountains } from './mountains.js'
import { parseAuroraSettings } from './options.js'
import { createRocks } from './rocks.js'
import { createBank, createIslets } from './shore.js'
import { createSky, pixelAngle } from './sky.js'

/** Where the viewer stands: on the shore, a little above the water. */
const EYE = new Vector3(0, 5.2, 4)
/** Pitch of the initial view above the horizon, in radians. */
const PITCH = 0.128

/**
 * Lists corrected URL options in a small notice at the bottom of the page and in the console.
 * Clicking the notice hides it.
 *
 * @param warnings - One message per corrected option; nothing is shown when empty.
 */
function showOptionWarnings(warnings: readonly string[]): void {
  if (warnings.length === 0) return
  for (const warning of warnings) console.warn(`[aurora-fjord] ${warning}`)
  const el = document.getElementById('notice')
  if (!el) return
  el.textContent = warnings.join('\n')
  el.title = 'Click to hide'
  el.addEventListener('click', () => {
    el.hidden = true
  })
  el.hidden = false
}

/** Initialise WebGPU, build the landscape and start the animation. */
async function main() {
  const settings = parseAuroraSettings(location.search)
  showOptionWarnings(settings.warnings)
  const target = new Vector3(0, EYE.y + 20 * Math.tan(PITCH), EYE.z - 20)
  const { renderer, scene, camera, controls } = await createExample(EYE.clone(), target)
  scene.clear()
  scene.background = null
  camera.near = 0.5
  camera.far = 300000
  auroraStrength.value = settings.aurora

  const curtains = createAurora(renderer)
  const cabins = createCabins()
  const islets = createIslets(renderer, cabins.lamps)
  const bank = createBank(renderer)
  cabins.useBake(islets.bake, islets.map)
  scene.add(createSky(), createMountains(renderer), islets.mesh, bank.mesh, cabins.group, ...curtains)
  scene.add(createRocks(renderer, bank.bake, bank.map))
  const fjord = createFjord(renderer, scene, camera)
  scene.add(...fjord.meshes)

  // A low bloom threshold gives the night its soft glow: the aurora, the windows and the moonlit
  // snow all spread a little light, as through a lens on a cold night. ACES then compresses it.
  const pipeline = new RenderPipeline(renderer)
  pipeline.outputColorTransform = false
  const scenePass = pass(scene, camera)
  const hdr = scenePass.getTextureNode('output')
  const glow = bloom(hdr, settings.bloom * 0.9, 0.55, 0.12)
  pipeline.outputNode = Fn(() => {
    const centred = screenUV.sub(0.5).mul(vec2(1.4, 1))
    const vignette = smoothstep(1.05, 0.25, length(centred)).mul(0.35).add(0.65)
    const color = hdr.rgb.add(glow.rgb).mul(vignette).mul(settings.exposure)
    const display = renderOutput(color, ACESFilmicToneMapping, SRGBColorSpace)
    // Dither before the 8 bit output, so the dark gradients of the night sky do not band.
    const noise = hash12(screenCoordinate.xy).add(hash12(screenCoordinate.xy.add(71.3))).sub(1)
    return vec4(display.rgb.add(noise.mul(1.5 / 255)), 1)
  })()

  const drawing = new Vector2()
  /** Advance every dynamic mesh to time `t` and draw the reflection. */
  function update(t: number) {
    clock.value = t
    renderer.getDrawingBufferSize(drawing)
    pixelAngle.value = (camera.fov * Math.PI / 180) / camera.zoom / drawing.y
    for (const curtain of curtains) curtain.tick(t)
    fjord.update(t)
  }

  /** Render one frame at time `t` to the canvas. */
  function draw(t: number) {
    update(t)
    pipeline.render()
  }

  controls.enablePan = false
  controls.minAzimuthAngle = -0.3
  controls.maxAzimuthAngle = 0.3
  controls.minPolarAngle = Math.PI / 2 - PITCH - 0.16
  controls.maxPolarAngle = Math.PI / 2 - PITCH + 0.09
  controls.minDistance = 14
  controls.maxDistance = 26
  controls.rotateSpeed = 0.3
  controls.saveState()
  let dirty = true
  controls.addEventListener('change', () => { dirty = true })

  /** Keep about 82° of horizontal view on wide screens and widen the vertical view on narrow ones. */
  function frame() {
    const halfWidth = Math.tan(41 * Math.PI / 180)
    camera.fov = Math.min(80, 2 * Math.atan(Math.max(Math.tan(26 * Math.PI / 180), halfWidth / camera.aspect)) * 180 / Math.PI)
    camera.updateProjectionMatrix()
    dirty = true
  }
  frame()
  window.addEventListener('resize', frame)
  renderer.domElement.addEventListener('dblclick', () => controls.reset())

  const requested = frozenTime()
  const fixed = requested !== null && Number.isFinite(requested) ? requested : null
  const toggle = document.querySelector<HTMLButtonElement>('#toggle')!
  let paused = fixed !== null
  let t = fixed ?? 0
  let previous = performance.now()
  /** Resume at the displayed time, including after opening a frozen frame. */
  function togglePause() {
    paused = !paused
    toggle.textContent = paused ? 'Play' : 'Pause'
    previous = performance.now()
  }
  toggle.textContent = paused ? 'Play' : 'Pause'
  toggle.addEventListener('click', togglePause)
  window.addEventListener('keydown', event => {
    if (event.code === 'Space' && event.target === document.body) {
      event.preventDefault()
      if (!event.repeat) togglePause()
    }
  })
  document.querySelector('#save')!.addEventListener('click', () => {
    // Copy the canvas right after drawing, before the browser discards its contents.
    draw(t)
    renderer.domElement.toBlob(blob => {
      if (!blob) return showMessage('Could not save the current frame.')
      const link = document.createElement('a')
      link.download = 'aurora-fjord.png'
      link.href = URL.createObjectURL(blob)
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
    })
  })
  installCapture(renderer, draw)
  renderer.setAnimationLoop(ms => {
    if (paused && !dirty) return
    dirty = false
    if (!paused) t += Math.min(0.1, Math.max(0, (ms - previous) / 1000))
    previous = ms
    draw(t)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
