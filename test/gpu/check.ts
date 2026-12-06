/**
 * Browser checks that run the real compute shaders and read the results back.
 * Run with `npm run test:gpu`; results are posted to `window.results`.
 */
import { Color, PerspectiveCamera, Scene, StorageBufferAttribute, WebGPURenderer, type IndirectStorageBufferAttribute } from 'three/webgpu'
import { DynamicMeshGenerator, evaluateHeight, evaluateSdf, validateHeightProfile, validateSdfNode, type SdfNode } from 'dynamic-mesh-generating'

/** One check outcome. */
interface Result {
  /** Check name. */
  readonly name: string
  /** Whether it passed. */
  readonly ok: boolean
  /** Details. */
  readonly detail: string
}

/** Collected results. */
const results: Result[] = []

/**
 * Records a check outcome.
 *
 * @param name - Check name.
 * @param ok - Whether it passed.
 * @param detail - Details.
 */
function check(name: string, ok: boolean, detail = ''): void {
  results.push({ name, ok, detail })
  const log = document.getElementById('log')
  if (log) log.textContent += `${ok ? 'PASS' : 'FAIL'} ${name} ${detail}\n`
}

/** Private fields of the drivers that the checks read back. */
interface DriverInternals {
  readonly positions: StorageBufferAttribute
  readonly normals: StorageBufferAttribute
  readonly drawArgs?: IndirectStorageBufferAttribute
}

/**
 * Returns the driver internals of a mesh.
 *
 * @param mesh - Mesh to inspect.
 * @returns The internals.
 */
function internals(mesh: DynamicMeshGenerator): DriverInternals {
  return (mesh as unknown as { driver: DriverInternals }).driver
}

/**
 * Ticks a mesh, renders and reads back the generated vertices.
 *
 * @param renderer - Renderer.
 * @param mesh - SDF mesh.
 * @param scene - Scene containing the mesh.
 * @param camera - Camera.
 * @param t - Time.
 * @returns Vertex count, positions and normals.
 */
async function runSdf(renderer: WebGPURenderer, mesh: DynamicMeshGenerator, scene: Scene, camera: PerspectiveCamera, t = 0) {
  mesh.tick(t)
  renderer.render(scene, camera)
  const d = internals(mesh)
  const args = new Uint32Array(await renderer.getArrayBufferAsync(d.drawArgs as IndirectStorageBufferAttribute))
  const count = args[0] ?? 0
  const pos = new Float32Array(await renderer.getArrayBufferAsync(d.positions))
  const nrm = new Float32Array(await renderer.getArrayBufferAsync(d.normals))
  return { count, args, pos, nrm }
}

/** Runs every check. */
async function main(): Promise<void> {
  // Errors before initialisation and on the WebGL backend.
  const early = new WebGPURenderer()
  try {
    DynamicMeshGenerator.fromSdf({ renderer: early, field: { kind: 'sphere', radius: 1 }, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, cells: [4, 4, 4] })
    check('uninitialised renderer throws Error', false)
  } catch (e) {
    check('uninitialised renderer throws Error', e instanceof Error && !(e instanceof RangeError), String(e))
  }
  const gl = new WebGPURenderer({ forceWebGL: true })
  await gl.init()
  try {
    new DynamicMeshGenerator({ renderer: gl, surface: { orientation: 'xz', size: [1, 1], segments: [2, 2] }, profile: { waves: [] } })
    check('WebGL backend throws Error', false)
  } catch (e) {
    check('WebGL backend throws Error', e instanceof Error && !(e instanceof RangeError), String(e))
  }

  const renderer = new WebGPURenderer()
  renderer.setSize(256, 256)
  document.body.appendChild(renderer.domElement)
  await renderer.init()
  const scene = new Scene()
  scene.background = new Color(0x223344)
  const camera = new PerspectiveCamera(50, 1, 0.1, 100)
  camera.position.set(0, 0, 6)

  try {
    DynamicMeshGenerator.fromSdf({ renderer, field: { kind: 'sphere', radius: 1 }, bounds: { min: [-1, -1, -1], max: [1, 1, 1] }, cells: [4000, 4000, 4000] })
    check('oversized grid throws RangeError', false)
  } catch (e) {
    check('oversized grid throws RangeError', e instanceof RangeError, String(e))
  }

  // SDF: vertices lie on the surface and normals point outward.
  const bounds = { min: [-2, -1.25, -1.25], max: [2, 1.25, 1.25] } as const
  const cells = [48, 30, 30] as const
  const step = Math.max(...[0, 1, 2].map((a) => (bounds.max[a]! - bounds.min[a]!) / cells[a]!))
  const spheres = (half: number): SdfNode => ({
    kind: 'smoothUnion',
    radius: 0.24,
    a: { kind: 'transform', translation: [-half, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
    b: { kind: 'transform', translation: [half, 0, 0], child: { kind: 'sphere', radius: 0.65 } },
  })
  const mesh = DynamicMeshGenerator.fromSdf({ renderer, field: spheres(0.5), bounds, cells })
  scene.add(mesh)
  const merged = await runSdf(renderer, mesh, scene, camera)
  check('indirect args keep instanceCount = 1', merged.args[1] === 1 && merged.args[2] === 0 && merged.args[3] === 0, `[${Array.from(merged.args)}]`)
  check('merged spheres produce triangles', merged.count > 0 && merged.count % 3 === 0, `vertices=${merged.count}`)
  const field = validateSdfNode(spheres(0.5))
  let maxErr = 0
  let badNormals = 0
  for (let i = 0; i < merged.count; i++) {
    const p = [merged.pos[i * 4]!, merged.pos[i * 4 + 1]!, merged.pos[i * 4 + 2]!] as const
    maxErr = Math.max(maxErr, Math.abs(evaluateSdf(field, p)))
    const e = 1e-3
    const g = [0, 1, 2].map((a) => {
      const hi = [...p] as [number, number, number]
      const lo = [...p] as [number, number, number]
      hi[a] = hi[a]! + e
      lo[a] = lo[a]! - e
      return evaluateSdf(field, hi) - evaluateSdf(field, lo)
    })
    const n = [merged.nrm[i * 4]!, merged.nrm[i * 4 + 1]!, merged.nrm[i * 4 + 2]!]
    if (g[0]! * n[0]! + g[1]! * n[1]! + g[2]! * n[2]! <= 0 || Math.abs(Math.hypot(...n) - 1) > 1e-3) badNormals++
  }
  check('SDF vertices lie on the zero surface', maxErr < step * 0.25, `max |f| = ${maxErr.toFixed(4)}, cell = ${step.toFixed(3)}`)
  check('SDF normals are unit and outward', badNormals === 0, `bad = ${badNormals}`)

  // Front faces point outward: the triangle normal agrees with the vertex normals.
  let flipped = 0
  for (let t = 0; t < merged.count / 3; t++) {
    const v = (k: number, c: number) => merged.pos[(t * 3 + k) * 4 + c]!
    const ab = [0, 1, 2].map((c) => v(1, c) - v(0, c))
    const ac = [0, 1, 2].map((c) => v(2, c) - v(0, c))
    const cr = [ab[1]! * ac[2]! - ab[2]! * ac[1]!, ab[2]! * ac[0]! - ab[0]! * ac[2]!, ab[0]! * ac[1]! - ab[1]! * ac[0]!]
    const n = [0, 1, 2].map((c) => merged.nrm[t * 12 + c]!)
    if (cr[0]! * n[0]! + cr[1]! * n[1]! + cr[2]! * n[2]! <= 0) flipped++
  }
  check('triangles wind counter clockwise seen from outside', flipped === 0, `flipped = ${flipped} of ${merged.count / 3}`)

  // Watertight: every edge is shared by exactly two triangles while the surface stays inside the bounds.
  const edges = new Map<string, number>()
  const key = (i: number) => [0, 1, 2].map((c) => merged.pos[i * 4 + c]!.toFixed(5)).join(',')
  for (let t = 0; t < merged.count / 3; t++) {
    for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) {
      const ka = key(t * 3 + a)
      const kb = key(t * 3 + b)
      const k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
      edges.set(k, (edges.get(k) ?? 0) + 1)
    }
  }
  const open = [...edges.values()].filter((n) => n !== 2).length
  check('closed surface is watertight', open === 0, `edges with != 2 faces: ${open} of ${edges.size}`)

  // Separated spheres, then a smaller field: the count follows the shape and stale triangles vanish.
  mesh.setField(spheres(0.95))
  const apart = await runSdf(renderer, mesh, scene, camera)
  check('separated spheres produce triangles', apart.count > 0, `vertices=${apart.count}`)
  mesh.setField({ kind: 'sphere', radius: 0.3 })
  const small = await runSdf(renderer, mesh, scene, camera)
  check('structure change rebuilds and shrinks the count', small.count > 0 && small.count < apart.count, `${apart.count} -> ${small.count}`)
  mesh.setField({ kind: 'transform', translation: [10, 0, 0], child: { kind: 'sphere', radius: 0.3 } })
  const empty = await runSdf(renderer, mesh, scene, camera)
  check('empty result draws nothing', empty.count === 0, `vertices=${empty.count}`)
  mesh.setField({ kind: 'sphere', radius: 0.3 })
  const again = await runSdf(renderer, mesh, scene, camera)
  check('count resets every tick', again.count === small.count, `${again.count} vs ${small.count}`)

  // Height surface inside an SDF.
  const wavyBox: SdfNode = {
    kind: 'intersection',
    a: { kind: 'heightSurface', orientation: 'xz', profile: { waves: [{ amplitude: 0.2, wavelength: 1.5, direction: [1, 0], speed: 1 }] } },
    b: { kind: 'box', halfExtents: [1, 0.8, 0.8] },
  }
  mesh.setField(wavyBox)
  const wavy = await runSdf(renderer, mesh, scene, camera, 0.7)
  let wavyErr = 0
  const wavyField = validateSdfNode(wavyBox)
  for (let i = 0; i < wavy.count; i++) {
    wavyErr = Math.max(wavyErr, Math.abs(evaluateSdf(wavyField, [wavy.pos[i * 4]!, wavy.pos[i * 4 + 1]!, wavy.pos[i * 4 + 2]!], 0.7)))
  }
  // Sharp box edges are cut by linear interpolation, so allow half a cell here.
  check('heightSurface and box intersection meshes correctly', wavy.count > 0 && wavyErr < step * 0.5, `vertices=${wavy.count}, max |f| = ${wavyErr.toFixed(4)}`)
  mesh.dispose()
  mesh.dispose()
  try {
    mesh.tick(0)
    check('tick after dispose throws', false)
  } catch (e) {
    check('tick after dispose throws', e instanceof Error, String(e))
  }
  scene.remove(mesh)

  // Height grids: positions and normals match the CPU reference.
  for (const orientation of ['xz', 'xy'] as const) {
    const profile = validateHeightProfile({
      waves: [
        { amplitude: 0.3, wavelength: 2, direction: [0.6, 0.8], speed: 0.7, phase: 0.2 },
        { amplitude: -0.1, wavelength: 0.9, direction: [1, 0], speed: -0.4 },
      ],
      heightMap: { resolution: [4, 3], origin: [-1, -0.5], size: [2, 1], samples: [0, 0.1, 0.2, 0, 0.3, -0.2, 0.5, 0, 0, 0, 0.1, 0] },
    })
    const grid = new DynamicMeshGenerator({ renderer, surface: { orientation, size: [4, 3], segments: [16, 12] }, profile })
    scene.add(grid)
    const t = 1.3
    grid.tick(t)
    renderer.render(scene, camera)
    const d = internals(grid)
    const pos = new Float32Array(await renderer.getArrayBufferAsync(d.positions))
    const nrm = new Float32Array(await renderer.getArrayBufferAsync(d.normals))
    let err = 0
    let nerr = 0
    for (let row = 0; row <= 12; row++) {
      for (let col = 0; col <= 16; col++) {
        const i = row * 17 + col
        const u = -2 + col * 0.25
        const v = -1.5 + row * 0.25
        const h = evaluateHeight(profile, u, v, t)
        const expected = orientation === 'xz' ? [u, h, v] : [u, v, h]
        for (let c = 0; c < 3; c++) err = Math.max(err, Math.abs(pos[i * 4 + c]! - expected[c]!))
        // Normal: compare with a central difference away from map kinks.
        const e = 1e-4
        const du = (evaluateHeight(profile, u + e, v, t) - evaluateHeight(profile, u - e, v, t)) / (2 * e)
        const dv = (evaluateHeight(profile, u, v + e, t) - evaluateHeight(profile, u, v - e, t)) / (2 * e)
        const n = orientation === 'xz' ? [-du, 1, -dv] : [-du, -dv, 1]
        const len = Math.hypot(...n)
        const onKink = Math.abs(((u + 1) / 2) * 3 - Math.round(((u + 1) / 2) * 3)) < 1e-6 || Math.abs((v + 0.5) * 2 - Math.round((v + 0.5) * 2)) < 1e-6
        if (!onKink) for (let c = 0; c < 3; c++) nerr = Math.max(nerr, Math.abs(nrm[i * 4 + c]! - n[c]! / len))
      }
    }
    check(`height grid ${orientation} positions match the CPU`, err < 1e-4, `max error ${err.toExponential(2)}`)
    check(`height grid ${orientation} normals match the CPU`, nerr < 1e-3, `max error ${nerr.toExponential(2)}`)

    // Changing the wave count rebuilds the shader.
    grid.setProfile({ waves: [{ amplitude: 0.5, wavelength: 3, direction: [1, 0], speed: 0 }] })
    grid.tick(0)
    renderer.render(scene, camera)
    const pos2 = new Float32Array(await renderer.getArrayBufferAsync(d.positions))
    const k = 5
    const u5 = -2 + k * 0.25
    const expectH = 0.5 * Math.sin(((2 * Math.PI) / 3) * u5)
    const got = orientation === 'xz' ? pos2[k * 4 + 1]! : pos2[k * 4 + 2]!
    check(`height grid ${orientation} setProfile applies on the next tick`, Math.abs(got - expectH) < 1e-4, `${got.toFixed(4)} vs ${expectH.toFixed(4)}`)
    try {
      grid.setField({ kind: 'sphere', radius: 1 })
      check('setField on a height grid throws', false)
    } catch (e) {
      check('setField on a height grid throws', e instanceof Error, String(e))
    }
    scene.remove(grid)
    grid.dispose()
  }
  ;(window as unknown as { results: Result[] }).results = results
}

main().catch((error: unknown) => {
  check('unexpected error', false, String(error instanceof Error ? error.stack : error))
  ;(window as unknown as { results: Result[] }).results = results
})
