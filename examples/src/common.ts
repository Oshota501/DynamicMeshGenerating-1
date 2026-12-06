/**
 * Shared setup for the examples: a WebGPU renderer, a scene with lights and an orbiting camera.
 */
import { WebGPURenderer, Scene, PerspectiveCamera, Color, DirectionalLight, HemisphereLight, Vector3 } from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

/** Everything an example needs to start its frame loop. */
export interface ExampleContext {
  /** Initialised WebGPU renderer. */
  readonly renderer: WebGPURenderer
  /** Scene with a sky colour and lights. */
  readonly scene: Scene
  /** Perspective camera. */
  readonly camera: PerspectiveCamera
  /** Orbit controls bound to the canvas. */
  readonly controls: OrbitControls
}

/**
 * Returns the fixed time requested with `?t=seconds`, used for reproducible screenshots.
 *
 * @returns The frozen time in seconds, or `null` to animate.
 */
export function frozenTime(): number | null {
  const t = new URLSearchParams(location.search).get('t')
  return t === null ? null : Number(t)
}

/**
 * Shows a message over the canvas, for example when WebGPU is unavailable.
 *
 * @param text - Message to show.
 */
export function showMessage(text: string): void {
  const el = document.getElementById('message')
  if (el) {
    el.textContent = text
    el.hidden = false
  }
}

/**
 * Creates the renderer on the WebGPU backend, a lit scene and a camera.
 *
 * @param cameraPosition - Initial camera position.
 * @param target - Point the camera looks at.
 * @returns The example context.
 * @throws Error when the browser does not support WebGPU.
 */
export async function createExample(cameraPosition: Vector3, target = new Vector3()): Promise<ExampleContext> {
  if (!('gpu' in navigator)) {
    showMessage('This example needs a browser with WebGPU (Chrome / Edge 113+, Safari 26+, Firefox 141+ on Windows).')
    throw new Error('WebGPU is not available')
  }
  const renderer = new WebGPURenderer({ antialias: true, forceWebGL: false })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(window.innerWidth, window.innerHeight)
  document.body.appendChild(renderer.domElement)
  await renderer.init()

  const scene = new Scene()
  scene.background = new Color(0xbfd9ea)
  scene.add(new HemisphereLight(0xeaf6ff, 0x3a4250, 1.4))
  const sun = new DirectionalLight(0xffffff, 2.6)
  sun.position.set(-4, 6, 3)
  scene.add(sun)

  const camera = new PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.05, 200)
  camera.position.copy(cameraPosition)
  const controls = new OrbitControls(camera, renderer.domElement)
  controls.target.copy(target)
  controls.update()

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(window.innerWidth, window.innerHeight)
  })
  return { renderer, scene, camera, controls }
}
