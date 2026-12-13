/** A vermilion gate assembled from curved beams, tapered columns, rope and folded paper. */
import {
  BoxGeometry,
  BufferAttribute,
  CatmullRomCurve3,
  Color,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  TorusGeometry,
  TubeGeometry,
  Vector3,
  type BufferGeometry,
} from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'

const HALF = 3.6 // half of the 7.2 total span
const RISE = 0.31 // upsweep of the lintel tips (kasagi ridge tips land on y = 5)
const LEAN = 0.018 // inward pillar lean (uchikorobi)
const PILLAR_X = 2.05
const ROPE = 1.92 // shimenawa half span, anchored inside the pillars

/** Clamp a paint or taper factor. */
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
/** Vertical displacement of the curved roof at a local x coordinate. */
const sweep = (x: number): number => RISE * clamp01(Math.abs(x) / HALF) ** 2.2
/** Height of the catenary approximated by a shallow parabola. */
const ropeY = (x: number): number => 2.92 - 0.24 * (1 - (x / ROPE) ** 2)

/** Box centred at (x, y, z), optionally rolled / yawed and split along x for bending. */
function box(w: number, h: number, d: number, x: number, y: number, z: number, rz = 0, ry = 0, seg = 1): BufferGeometry {
  return new BoxGeometry(w, h, d, seg).rotateY(ry).rotateZ(rz).translate(x, y, z)
}

/** Lifts a beam onto the shared lintel curve and flares its depth toward the tips. */
function bend(geo: BufferGeometry): BufferGeometry {
  const p = geo.getAttribute('position')
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i)
    p.setY(i, p.getY(i) + sweep(x))
    p.setZ(i, p.getZ(i) * (1 + 0.22 * clamp01(Math.abs(x) / HALF) ** 4))
  }
  geo.computeVertexNormals()
  return geo
}

/** Leans a pillar-local part inward and moves it to side s (-1 left, +1 right). */
const stand = (geo: BufferGeometry, s: number): BufferGeometry => geo.rotateZ(s * LEAN).translate(s * PILLAR_X, 0, 0)

/** Bakes a low-to-high gradient, soft lacquer grain and waterline dampness into vertex colours. */
function tint(geo: BufferGeometry, low: number, high: number, grain: number): BufferGeometry {
  const p = geo.getAttribute('position')
  const a = new Color(low)
  const b = new Color(high)
  const c = new Color()
  const col = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const n = 0.6 * Math.sin(x * 2.7 + y * 6.3) + 0.4 * Math.sin(z * 11 - y * 3.1 + x * 1.3)
    const damp = y < 0 ? 0.45 : 0.62 + 0.38 * clamp01(y / 1.6)
    c.copy(a).lerp(b, clamp01(y / 5)).multiplyScalar((1 + grain * n) * damp)
    col.set([c.r, c.g, c.b], i * 3)
  }
  geo.setAttribute('color', new BufferAttribute(col, 3))
  return geo
}

/** Build a five-unit gate with its feet extending below the waterline. */
export function createTorii(): Group {
  const lacquer: BufferGeometry[] = []
  const metal: BufferGeometry[] = []
  const matte: BufferGeometry[] = []
  /** Collect tinted parts by finish for a single draw per material. */
  const paint = (out: BufferGeometry[], low: number, high: number, grain: number) => (...geos: BufferGeometry[]): void => {
    for (const g of geos) out.push(tint(g, low, high, grain))
  }
  const red = paint(lacquer, 0xb5210c, 0xff5127, 0.06)
  const black = paint(lacquer, 0x16102a, 0x322336, 0.12)
  const gold = paint(metal, 0x8a5f1e, 0xf2c75c, 0.1)
  const straw = paint(matte, 0xa48a55, 0xdcc58c, 0.22)
  const paper = paint(matte, 0xece7db, 0xfdfbf5, 0.02)
  /** Create a beam or sleeve following the roof. */
  const beam = (w: number, h: number, d: number, y: number, x = 0, seg = 48): BufferGeometry =>
    bend(box(w, h, d, x, y, 0, 0, 0, seg))

  // Layered lintels: vermilion shimaki under an upswept black kasagi (body, eave cap, ridge).
  red(beam(6.4, 0.24, 0.34, 4.24))
  black(beam(6.9, 0.2, 0.44, 4.46), beam(7.2, 0.08, 0.6, 4.6), beam(7.1, 0.06, 0.34, 4.67))
  // Tie beam, centre strut and blank framed plaque.
  red(box(5.8, 0.28, 0.2, 0, 3.2, 0, 0, 0, 12), box(0.22, 0.8, 0.16, 0, 3.73, 0))
  gold(box(0.62, 0.72, 0.05, 0, 3.73, 0.1))
  black(box(0.5, 0.6, 0.05, 0, 3.73, 0.12))

  // A small gilt sun over a ridge on the dedication plaque.
  gold(
    new TorusGeometry(0.171, 0.018, 6, 32).translate(0, 3.74, 0.158),
    new CylinderGeometry(0.051, 0.051, 0.021, 20).rotateX(Math.PI / 2).translate(0, 3.8, 0.157),
    box(0.19, 0.022, 0.024, -0.065, 3.68, 0.157, 0.55),
    box(0.19, 0.022, 0.024, 0.065, 3.68, 0.157, -0.55),
  )

  for (const s of [-1, 1]) {
    // Tapered pillar, lacquered black foot, wedge, gold rings and gilded beam-end sleeves.
    red(stand(new CylinderGeometry(0.19, 0.235, 4.63, 28, 8).translate(0, 1.965, 0), s))
    black(stand(new CylinderGeometry(0.262, 0.272, 0.8, 28, 2).translate(0, 0.05, 0), s), box(0.07, 0.4, 0.12, s * 2.23, 3.2, 0))
    gold(
      stand(new TorusGeometry(0.258, 0.022, 8, 36).rotateX(Math.PI / 2).translate(0, 0.46, 0), s),
      stand(new CylinderGeometry(0.212, 0.212, 0.14, 28).translate(0, 4.13, 0), s),
      beam(0.14, 0.23, 0.47, 4.46, s * 3.39, 2),
      beam(0.12, 0.26, 0.37, 4.24, s * 3.15, 2),
    )
  }

  // Braided shimenawa: three helical strands that thicken toward the middle.
  for (let k = 0; k < 3; k++) {
    const pts: Vector3[] = []
    for (let i = 0; i <= 120; i++) {
      const u = i / 60 - 1
      const a = (k * 2 * Math.PI) / 3 + u * 9 * Math.PI
      const r = 0.045 + 0.035 * (1 - u * u)
      pts.push(new Vector3(ROPE * u, ropeY(ROPE * u) + r * Math.cos(a), 0.02 + r * Math.sin(a)))
    }
    straw(new TubeGeometry(new CatmullRomCurve3(pts), 240, 0.055, 6))
  }
  // Straw tassels and zigzag folded paper shide.
  for (const x of [-0.88, 0, 0.88]) straw(new CylinderGeometry(0.025, 0.055, 0.32, 10).translate(x, ropeY(x) - 0.25, 0.02))
  for (const x of [-1.28, -0.48, 0.48, 1.28]) {
    const s = Math.sign(x)
    for (let k = 0; k < 4; k++) {
      const f = k % 2 ? 1 : -1
      paper(box(0.11, 0.15, 0.012, x + s * (f + 1) * 0.03, ropeY(x) - 0.17 - k * 0.14, 0.02, s * f * 0.06, s * f * 0.45))
    }
  }

  const group = new Group()
  group.name = 'Torii'
  const batches: [string, BufferGeometry[], MeshStandardMaterial][] = [
    ['lacquer', lacquer, new MeshStandardMaterial({ vertexColors: true, roughness: 0.45 })],
    ['gold', metal, new MeshStandardMaterial({ vertexColors: true, roughness: 0.32, metalness: 0.6 })],
    ['fiber', matte, new MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })],
  ]
  for (const [name, geos, material] of batches) {
    const geometry = mergeGeometries(geos)
    if (!geometry) throw new Error(`createTorii: failed to merge ${name}`)
    for (const g of geos) g.dispose()
    const mesh = new Mesh(geometry, material)
    mesh.name = `Torii.${name}`
    mesh.matrixAutoUpdate = false
    group.add(mesh)
  }
  return group
}
