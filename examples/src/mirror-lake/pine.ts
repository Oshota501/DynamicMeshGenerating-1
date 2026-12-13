/**
 * Procedural windswept Japanese black pine (Pinus thunbergii) silhouette for a three.js WebGPU sunset scene.
 */
import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, Mesh, MeshBasicMaterial, Vector3 } from 'three/webgpu'
import { hashLattice } from '../grassland/noise.js'

/** Midnight indigo shadow tone shared by bark and needles. */
const SHADOW = new Color(0x14132b)
/** Subtle plum highlight for upper surfaces and the lit bark side. */
const PLUM = new Color(0x3b2442)
/** Deepest tone for pad undersides and needle roots. */
const DEEP = new Color(0x0b0a1a)
/** View axis, used to orient needle blades and tube frames toward the camera. */
const Z = new Vector3(0, 0, 1)

/** Random source returning floats in [0, 1). */
type Rng = () => number

/** Accumulates non-indexed triangles with per-vertex colours. */
class Builder {
  readonly pos: number[] = []
  readonly col: number[] = []

  /** Append a triangle with optional per-corner shading. */
  tri(a: Vector3, b: Vector3, c: Vector3, ca: Color, cb: Color = ca, cc: Color = cb): void {
    this.pos.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z)
    this.col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b)
  }
}

/**
 * Grows a gestural polyline with abrupt angular bends, depth jitter and a steady pull toward the wind.
 * @param rng - Random source.
 * @param start - Root point.
 * @param dir - Initial heading.
 * @param steps - Segment count.
 * @param len - Mean segment length.
 * @param bend - Max bend angle in radians.
 * @param pull - Wind direction the heading drifts toward.
 * @param amt - Pull strength per step.
 * @returns Points from root to tip.
 */
function path(rng: Rng, start: Vector3, dir: Vector3, steps: number, len: number, bend: number, pull: Vector3, amt: number): Vector3[] {
  const pts = [start.clone()]
  const d = dir.clone().normalize()
  const wind = pull.clone().normalize()
  for (let i = 0; i < steps; i++) {
    if (rng() < 0.6) d.applyAxisAngle(Z, (rng() - 0.5) * bend)
    d.lerp(wind, amt)
    d.z += (rng() - 0.5) * 0.3
    d.normalize()
    pts.push(pts[pts.length - 1]!.clone().addScaledVector(d, len * (0.75 + rng() * 0.5)))
  }
  return pts
}

/**
 * Emits a twisting, tapering pentagonal tube along a polyline with a plum-lit flank.
 * @param b - Target builder.
 * @param pts - Centre line.
 * @param r0 - Root radius.
 * @param r1 - Tip radius.
 */
function tube(b: Builder, pts: Vector3[], r0: number, r1: number): void {
  const sides = 5
  const tones = Array.from({ length: sides }, (_, s) => new Color().lerpColors(SHADOW, PLUM, Math.max(0, Math.cos((s / sides) * Math.PI * 2)) * 0.45))
  let prev: Vector3[] = []
  pts.forEach((p, i) => {
    const dir = pts[Math.min(i + 1, pts.length - 1)]!.clone().sub(pts[Math.max(i - 1, 0)]!).normalize()
    const u = new Vector3().crossVectors(Z, dir)
    if (u.lengthSq() < 1e-6) u.set(1, 0, 0)
    u.normalize().applyAxisAngle(dir, i * 0.35)
    const v = new Vector3().crossVectors(dir, u)
    const r = r0 + (r1 - r0) * Math.pow(i / (pts.length - 1), 0.6)
    const ring = Array.from({ length: sides }, (_, s) => {
      const a = (s / sides) * Math.PI * 2
      return p.clone().addScaledVector(u, Math.cos(a) * r).addScaledVector(v, Math.sin(a) * r)
    })
    if (prev.length) for (let s = 0; s < sides; s++) {
      const n = (s + 1) % sides
      b.tri(prev[s]!, prev[n]!, ring[n]!, tones[s]!, tones[n]!, tones[n]!)
      b.tri(prev[s]!, ring[n]!, ring[s]!, tones[s]!, tones[n]!, tones[s]!)
    }
    prev = ring
  })
}

/**
 * Emits a flattened, lobed cloud pad of needle fans whose varied lengths tear the silhouette into lace.
 * @param b - Target builder.
 * @param rng - Random source.
 * @param c - Pad centre.
 * @param w - Pad half width.
 * @param needles - Approximate needle (triangle) budget.
 */
function pad(b: Builder, rng: Rng, c: Vector3, w: number, needles: number): void {
  const per = 24
  const phase = rng() * Math.PI * 2
  for (let k = 0; k < Math.max(1, Math.floor(needles / per)); k++) {
    const a = rng() * Math.PI * 2
    const r = Math.sqrt(rng()) * (0.7 + 0.3 * Math.sin(a * 3 + phase))
    const base = new Vector3(c.x + Math.cos(a) * r * w, c.y + (rng() - 0.35) * w * 0.39 - r * r * w * 0.15, c.z + Math.sin(a) * r * w * 0.7)
    const lift = Math.min(1, Math.max(0, (base.y - c.y) / (w * 0.2) + 0.5))
    const root = new Color().lerpColors(DEEP, SHADOW, lift)
    for (let n = 0; n < per; n++) {
      const t = rng() * Math.PI * 2
      const dir = new Vector3(Math.cos(t), (rng() - 0.3) * 0.93, Math.sin(t) * 0.8).normalize()
      const tip = base.clone().addScaledVector(dir, w * (0.15 + rng() ** 2 * 0.41))
      const side = new Vector3().crossVectors(dir, Z).normalize().multiplyScalar(w * 0.046)
      const hue = new Color().lerpColors(SHADOW, PLUM, lift * rng() * (dir.y > 0 ? 0.9 : 0.4))
      b.tri(base.clone().sub(side), base.clone().add(side), tip, root, root, hue)
    }
  }
}

/**
 * Builds a unique windswept black pine silhouette as a single draw call.
 * @param seed - Integer controlling the branching pattern.
 * @returns A one-unit tall, 1.2-unit wide tree rooted at the origin and facing +Z.
 */
export function createPine(seed: number): Mesh {
  let sample = 0
  /** Independent stream per tree, so adding an island does not change the others. */
  const rng = () => hashLattice(sample++, seed, 19)
  const b = new Builder()
  const wind = new Vector3(0.55 + rng() * 0.25, 0.8, 0)
  const trunk = path(rng, new Vector3(), new Vector3(-0.3 + rng() * 0.15, 1, 0), 9, 0.1, 0.9, wind, 0.22)
  tube(b, trunk, 0.041, 0.009)
  const pads: Array<[Vector3, number]> = [[trunk[trunk.length - 1]!.clone(), 0.19 + rng() * 0.05]]
  for (let i = 2; i < trunk.length - 1; i++) {
    if (rng() < 0.08) continue
    const side = i % 2 === 0 ? 1 : -1
    const h = i / trunk.length
    const reach = (side > 0 ? 0.34 : 0.17) * (1.3 - h * 0.7) * (0.8 + rng() * 0.4)
    const dir = new Vector3(side, (rng() - 0.55) * 0.6, (rng() - 0.5) * 0.9)
    const limb = path(rng, trunk[i]!, dir, 5, reach / 5, 0.8, new Vector3(side, 0.05, 0), 0.15)
    tube(b, limb, 0.018 * (1.1 - h), 0.005)
    const w = (0.1 + rng() * 0.07) * (1.15 - h * 0.4)
    pads.push([limb[5]!.clone().setY(limb[5]!.y + w * 0.15), w])
    const fork = path(rng, limb[2]!, new Vector3(side, 1.4, 0.25), 3, 0.038, 1.2, dir, 0.15)
    tube(b, fork, 0.011, 0.003)
    pads.push([fork[3]!, w * 0.83], [limb[3]!, w * 0.62])
  }
  const budget = Math.floor(13500 / pads.length)
  for (const [c, w] of pads) pad(b, rng, c, w, budget)
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(b.pos, 3))
  geo.setAttribute('color', new Float32BufferAttribute(b.col, 3))
  geo.computeBoundingBox()
  const box = geo.boundingBox!
  const sy = 1 / Math.max(1e-3, box.max.y)
  const sx = 1.2 / Math.max(1e-3, box.max.x - box.min.x)
  geo.scale(sx, sy, sx)
  geo.computeBoundingSphere()
  return new Mesh(geo, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide }))
}
