/**
 * Browser checks for `DynamicInstances` and `DynamicInstanceBatch`: the update shader writes
 * different values for different IDs, CPU writes reach single instances, batches draw GPU-updated
 * poses without reading them back, and each batch issues exactly one draw call per render pass.
 */
import {
  Color,
  DirectionalLight,
  Mesh,
  MeshBasicNodeMaterial,
  MeshStandardNodeMaterial,
  OrthographicCamera,
  PlaneGeometry,
  RenderTarget,
  Scene,
  StorageBufferAttribute,
  UnsignedByteType,
  type WebGPURenderer,
} from 'three/webgpu'
import { Fn, float, instanceIndex, normalWorld, storage, varyingProperty, vec3, vec4 } from 'three/tsl'
import { DynamicInstances, type DynamicInstanceBatch } from 'dynamic-mesh-generating'

/** Records one check outcome. */
export type Check = (name: string, ok: boolean, detail?: string) => void

/** One render pass seen by the GPU: its draw calls and whether it began inside another pass. */
interface Pass {
  /** Draw function names in call order. */
  readonly draws: string[]
  /** Whether another pass was open when it began (three.js renders shadow maps this way). */
  readonly nested: boolean
}

/** Passes recorded during {@link renderAndRead}, in the order they began. */
let passes: Pass[] = []
/** The pass record of each pass encoder. */
const passOf = new WeakMap<object, Pass>()
/** Number of open passes. */
let openPasses = 0

/**
 * Wraps the WebGPU draw functions so the checks can count the draw calls that actually reach the
 * GPU (three.js does not count indirect draws in `renderer.info`). Draws are attributed to the
 * encoder that issued them, since shadow passes begin while the main pass is open.
 */
function instrumentDrawCalls(): void {
  const gpu = globalThis as unknown as Record<string, { prototype: Record<string, (...args: unknown[]) => unknown> }>
  const encoder = gpu.GPURenderPassEncoder!.prototype
  for (const name of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) {
    const original = encoder[name] as (...args: unknown[]) => unknown
    encoder[name] = function (this: object, ...args: unknown[]) {
      passOf.get(this)?.draws.push(name)
      return original.apply(this, args)
    }
  }
  const end = encoder.end as (...args: unknown[]) => unknown
  encoder.end = function (this: object, ...args: unknown[]) {
    openPasses -= 1
    return end.apply(this, args)
  }
  const commands = gpu.GPUCommandEncoder!.prototype
  const begin = commands.beginRenderPass as (...args: unknown[]) => object
  commands.beginRenderPass = function (this: unknown, ...args: unknown[]) {
    const pass = begin.apply(this, args)
    const record: Pass = { draws: [], nested: openPasses > 0 }
    openPasses += 1
    passes.push(record)
    passOf.set(pass, record)
    return pass
  }
}

/**
 * Renders a scene into a small render target and returns the draw calls of each pass and the pixels.
 *
 * @param renderer - Renderer.
 * @param scene - Scene.
 * @param camera - Camera.
 * @returns Draw calls per pass and RGBA bytes, rows from the top.
 */
async function renderAndRead(renderer: WebGPURenderer, scene: Scene, camera: OrthographicCamera) {
  const target = new RenderTarget(WIDTH, HEIGHT, { type: UnsignedByteType })
  renderer.setRenderTarget(target)
  passes = []
  renderer.render(scene, camera)
  const drawn = passes
  passes = []
  const pixels = new Uint8Array((await renderer.readRenderTargetPixelsAsync(target, 0, 0, WIDTH, HEIGHT)) as Uint8Array)
  renderer.setRenderTarget(null)
  target.dispose()
  return { passes: drawn, pixels }
}

/** Render target size; the orthographic camera shows x from -4 to 4 and y from -2 to 2. */
const WIDTH = 256
/** See {@link WIDTH}. */
const HEIGHT = 128

/**
 * Returns the RGB bytes at a point of the camera's view plane.
 *
 * @param pixels - RGBA bytes from {@link renderAndRead}.
 * @param x - View plane x from -4 to 4.
 * @param y - View plane y from -2 to 2.
 * @returns `[r, g, b]` from 0 to 255.
 */
function pixelAt(pixels: Uint8Array, x: number, y: number): [number, number, number] {
  const px = Math.min(WIDTH - 1, Math.floor(((x + 4) / 8) * WIDTH))
  const py = Math.min(HEIGHT - 1, Math.floor(((2 - y) / 4) * HEIGHT))
  const i = (py * WIDTH + px) * 4
  return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!]
}

/**
 * Reads back the instance buffer of a set of instances.
 *
 * @param renderer - Renderer.
 * @param instances - The instances.
 * @returns The buffer contents.
 */
async function readInstances(renderer: WebGPURenderer, instances: object): Promise<Float32Array> {
  const store = (instances as unknown as { store: { data: StorageBufferAttribute } }).store
  return new Float32Array(await renderer.getArrayBufferAsync(store.data))
}

/**
 * Reads back the indirect arguments and the chosen indices of a selective batch.
 *
 * @param renderer - Renderer.
 * @param batch - The batch.
 * @returns Instance count and the chosen indices.
 */
async function readSelection(renderer: WebGPURenderer, batch: DynamicInstanceBatch) {
  const internals = batch as unknown as { args: StorageBufferAttribute; list: StorageBufferAttribute }
  const args = new Uint32Array(await renderer.getArrayBufferAsync(internals.args))
  const list = new Uint32Array(await renderer.getArrayBufferAsync(internals.list))
  const count = args[1]!
  return { count, args, chosen: Array.from(list.subarray(0, count)).sort((a, b) => a - b) }
}

/**
 * Runs the instancing checks.
 *
 * @param renderer - Initialised WebGPU renderer.
 * @param check - Records a result.
 */
export async function checkInstancing(renderer: WebGPURenderer, check: Check): Promise<void> {
  instrumentDrawCalls()

  // --- The update shader: every instance runs the same code, the ID makes the difference. ---
  const count = 300
  const ids = Array.from({ length: count }, (_, i) => 1000 + 3 * i)
  const speeds = Array.from({ length: count }, (_, i) => 0.5 * (i % 7) + 0.25)
  const swarm = new DynamicInstances({
    renderer,
    count,
    ids,
    attributes: { speed: { type: 'float', values: speeds } },
    state: { travelled: { type: 'float' }, velocity: { type: 'vec3', values: new Array(count * 3).fill(0) } },
    update: ({ id, time, delta, position, state, attributes }) => {
      state.travelled.addAssign(attributes.speed.mul(delta))
      state.velocity.assign(vec3(attributes.speed, 0, 0))
      position.assign(vec3(float(id), time, state.travelled))
    },
  })
  swarm.update(0)
  swarm.update(1)
  swarm.update(2.5)
  let data = await readInstances(renderer, swarm)
  const slot = (s: number, i: number, c: number) => data[(s * count + i) * 4 + c]!
  let worst = 0
  for (let i = 0; i < count; i++) {
    worst = Math.max(
      worst,
      Math.abs(slot(0, i, 0) - ids[i]!),
      Math.abs(slot(0, i, 1) - 2.5),
      Math.abs(slot(0, i, 2) - speeds[i]! * 2.5),
      Math.abs(slot(3, i, 0) - speeds[i]! * 2.5),
      Math.abs(slot(4, i, 0) - speeds[i]!),
    )
  }
  check('update shader writes per-ID values that carry over between updates', worst < 1e-4, `max error ${worst.toExponential(2)} over ${count} instances`)

  // CPU writes change one instance only; the GPU keeps the evolved state of the others.
  swarm.setInstance(7, { state: { travelled: 100 }, position: [1, 2, 3] })
  swarm.update(3.5)
  data = await readInstances(renderer, swarm)
  const writeOk = Math.abs(slot(3, 7, 0) - (100 + speeds[7]!)) < 1e-4 && Math.abs(slot(3, 8, 0) - speeds[8]! * 3.5) < 1e-4
  check('setInstance writes one instance and keeps the GPU state of the rest', writeOk, `#7 ${slot(3, 7, 0).toFixed(3)}, #8 ${slot(3, 8, 0).toFixed(3)}`)

  swarm.reset()
  swarm.update(10)
  data = await readInstances(renderer, swarm)
  check('reset restores the initial values and the next delta is 0', slot(3, 5, 0) === 0 && slot(0, 5, 1) === 10, `travelled ${slot(3, 5, 0)}`)

  // instanceNodes(): the application's own compute shader reads the GPU positions.
  const probe = new StorageBufferAttribute(new Float32Array(count * 4), 4)
  const probeNode = storage(probe, 'vec4', count)
  const read = Fn(() => {
    const instance = swarm.instanceNodes(instanceIndex)
    probeNode.element(instanceIndex).assign(vec4(instance.position, float(instance.id)))
  })().compute(count)
  await renderer.computeAsync(read)
  const probed = new Float32Array(await renderer.getArrayBufferAsync(probe))
  check('instanceNodes() reads positions and IDs in another shader', probed[4 * 9]! === ids[9] && probed[4 * 9 + 3]! === ids[9], `#9 -> ${probed[4 * 9]}`)
  read.dispose()
  probe.dispose()

  try {
    swarm.setInstance(count, { position: [0, 0, 0] })
    check('setInstance with an index out of range throws RangeError', false)
  } catch (e) {
    check('setInstance with an index out of range throws RangeError', e instanceof RangeError, String(e))
  }
  swarm.dispose()
  swarm.dispose()
  try {
    swarm.update(0)
    check('update after dispose throws', false)
  } catch (e) {
    check('update after dispose throws', e instanceof Error, String(e))
  }

  // --- Drawing: the GPU moves eight quads into a row; the batch draws them in one call. ---
  const scene = new Scene()
  scene.background = new Color(0)
  const camera = new OrthographicCamera(-4, 4, 2, -2, 0.1, 100)
  camera.position.set(0, 0, 10)
  camera.lookAt(0, 0, 0)
  const row = 8
  const tints = Array.from({ length: row }, (_, i) => (i % 2 ? [0, 1, 0] : [1, 0, 0])).flat()
  const quads = new DynamicInstances({
    renderer,
    count: row,
    // Every quad starts at the origin; only the update shader spreads them out.
    attributes: { tint: { type: 'vec3', values: tints }, lift: { type: 'float', values: new Array(row).fill(0).map((_, i) => (i === 3 ? 1 : 0)) } },
    update: ({ index, position }) => {
      position.assign(vec3(float(index).sub(3.5), 0, 0))
    },
  })
  const geometry = new PlaneGeometry(0.5, 0.5)
  const material = new MeshBasicNodeMaterial()
  const tint = varyingProperty('vec3', 'vTestTint')
  const batch = quads.createBatch({
    geometry,
    material,
    vertex: ({ objectPosition, attributes }) => {
      tint.assign(attributes.tint)
      return { position: objectPosition.add(vec3(0, attributes.lift, 0)) }
    },
  })
  material.colorNode = tint
  scene.add(batch)
  quads.tick(0, camera)
  const drawn = await renderAndRead(renderer, scene, camera)
  const colors = Array.from({ length: row }, (_, i) => pixelAt(drawn.pixels, i - 3.5, i === 3 ? 1 : 0))
  const placed = colors.every((c, i) => (i % 2 ? c[1] > 200 && c[0] < 50 : c[0] > 200 && c[1] < 50))
  const gap = pixelAt(drawn.pixels, -3, 0)
  const lifted = pixelAt(drawn.pixels, -0.5, 0)
  check(
    'batch draws GPU-updated positions and per-instance attributes without readback',
    placed && gap.every((v) => v < 10) && lifted.every((v) => v < 10),
    `colours ${colors.map((c) => c.join('/')).join(' ')}, gap ${gap.join('/')}`,
  )
  check(
    'a batch without selection is one instanced draw call',
    drawn.passes.length === 1 && drawn.passes[0]!.draws.join() === 'drawIndexed',
    JSON.stringify(drawn.passes),
  )

  try {
    quads.createBatch({ geometry, material })
    check('a material used by another batch throws RangeError', false)
  } catch (e) {
    check('a material used by another batch throws RangeError', e instanceof RangeError, String(e))
  }
  scene.remove(batch)
  quads.dispose()
  check('dispose restores the material position node and disposes the batches', material.positionNode === null, String(material.positionNode))

  // --- Selection: two batches split the instances on the GPU, each with one indirect draw. ---
  const many = 64
  const spread = new DynamicInstances({
    renderer,
    count: many,
    attributes: { kind: { type: 'float', values: Array.from({ length: many }, (_, i) => i % 3) } },
    update: ({ index, position }) => {
      // An 8 x 8 grid from -3.5 to 3.5 in x and -1.75 to 1.75 in y.
      position.assign(vec3(float(index.mod(8)).sub(3.5), float(index.div(8)).sub(3.5).mul(0.5), 0))
    },
  })
  const red = new MeshBasicNodeMaterial({ color: 0xff0000 })
  const blue = new MeshBasicNodeMaterial({ color: 0x0000ff })
  const small = new PlaneGeometry(0.3, 0.3)
  const left = spread.createBatch({ geometry: small, material: red, select: ({ position }) => position.x.lessThan(0) })
  const rightKind = spread.createBatch({
    geometry: small,
    material: blue,
    select: ({ position, attributes, inView }) => position.x.greaterThan(0).and(attributes.kind.equal(0)).and(inView(0.2)),
  })
  const floor = new Mesh(new PlaneGeometry(20, 20), new MeshStandardNodeMaterial({ color: 0x808080 }))
  floor.position.z = -1
  floor.receiveShadow = true
  const sun = new DirectionalLight(0xffffff, 2)
  sun.position.set(1, 1, 5)
  sun.castShadow = true
  left.castShadow = true
  rightKind.castShadow = true
  const shadowScene = new Scene()
  shadowScene.background = new Color(0)
  shadowScene.add(left, rightKind, floor, sun)
  renderer.shadowMap.enabled = true
  spread.tick(0, camera)
  const leftSel = await readSelection(renderer, left)
  const rightSel = await readSelection(renderer, rightKind)
  const expectLeft = Array.from({ length: many }, (_, i) => i).filter((i) => i % 8 < 4)
  const expectRight = Array.from({ length: many }, (_, i) => i).filter((i) => i % 8 >= 4 && i % 3 === 0)
  check(
    'select predicates choose instances on the GPU',
    JSON.stringify(leftSel.chosen) === JSON.stringify(expectLeft) && JSON.stringify(rightSel.chosen) === JSON.stringify(expectRight),
    `left ${leftSel.count}/${expectLeft.length}, right ${rightSel.count}/${expectRight.length}`,
  )
  const shaded = await renderAndRead(renderer, shadowScene, camera)
  const mainPass = shaded.passes.find((p) => !p.nested)
  const shadowPass = shaded.passes.find((p) => p.nested)
  check(
    'each selective batch is one indirect draw call per render pass, shadow pass included',
    shaded.passes.length === 2 &&
      shadowPass?.draws.join() === 'drawIndexedIndirect,drawIndexedIndirect' &&
      mainPass?.draws.filter((d) => d === 'drawIndexedIndirect').length === 2 &&
      mainPass.draws.length === 3,
    JSON.stringify(shaded.passes),
  )
  // Instance 0 (x -3.5, left), instance 6 (x 2.5, kind 0: right batch), instance 7 (x 3.5, kind 1: no batch).
  const leftPixel = pixelAt(shaded.pixels, -3.5, -1.75)
  const chosenPixel = pixelAt(shaded.pixels, 2.5, -1.75)
  const skippedPixel = pixelAt(shaded.pixels, 3.5, -1.75)
  check(
    'selected instances are drawn and the others are not',
    leftPixel[0] > 200 && leftPixel[2] < 50 && chosenPixel[2] > 200 && chosenPixel[0] < 50 && skippedPixel[2] - skippedPixel[0] < 30,
    `left ${leftPixel.join('/')}, chosen ${chosenPixel.join('/')}, skipped ${skippedPixel.join('/')}`,
  )

  // Moving the camera away changes inView() on the next selection.
  camera.position.set(100, 0, 10)
  camera.updateMatrixWorld()
  spread.select(camera)
  const away = await readSelection(renderer, rightKind)
  check('inView() follows the camera passed to select()', away.count === 0, `chosen ${away.count}`)
  camera.position.set(0, 0, 10)
  camera.updateMatrixWorld()
  renderer.shadowMap.enabled = false
  spread.dispose()
  shadowScene.clear()

  // --- Normals follow the instance orientation. ---
  const turned = new DynamicInstances({
    renderer,
    count: 1,
    // 90 degrees about +y: the plane normal +z becomes +x.
    orientations: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
  })
  const normalMaterial = new MeshBasicNodeMaterial()
  normalMaterial.colorNode = normalWorld.mul(0.5).add(0.5)
  const side = new OrthographicCamera(-4, 4, 2, -2, 0.1, 100)
  side.position.set(10, 0, 0)
  side.lookAt(0, 0, 0)
  const normalScene = new Scene()
  normalScene.background = new Color(0)
  normalScene.add(turned.createBatch({ geometry: new PlaneGeometry(2, 2), material: normalMaterial }))
  turned.tick(0, side)
  const normalShot = await renderAndRead(renderer, normalScene, side)
  const n = pixelAt(normalShot.pixels, 0, 0)
  check('normals are rotated with the instance', n[0] > 240 && Math.abs(n[1] - 128) < 8 && Math.abs(n[2] - 128) < 8, `colour ${n.join('/')}`)
  turned.dispose()
}
