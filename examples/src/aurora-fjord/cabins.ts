/**
 * Red fishing cabins (rorbuer) on stilts at the edge of the islet: walls in Falu red, white corner
 * boards and bargeboards, snow on the roofs, and warm light in some of the windows. The window
 * light glows through the bloom, falls on the snow around the cabins and is drawn again, streaked
 * by the swell, in the reflection.
 *
 * @packageDocumentation
 */
import {
  BoxGeometry, BufferGeometry, Color, Float32BufferAttribute, Group, Mesh, MeshBasicNodeMaterial, Vector3,
} from 'three/webgpu'
import {
  Discard, Fn, If, attribute, dot, max, min, mix, normalWorld, positionWorld, smoothstep, texture, vec2, vec3,
} from 'three/tsl'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import type { DataTexture } from 'three/webgpu'
import type { LightBake } from './bake.js'
import { AURORA_DIRECTION, AURORA_LIGHT, MOON, MOON_LIGHT, SKY_LIGHT, mirrorPass } from './lighting.js'
import { CABIN_ISLET, isletHeight } from './shore.js'
import { LAMPLIGHT } from './snow.js'
import { fbm2, type TslNode } from '../grassland/tsl.js'

/** Size and windows of one cabin, before it is seated on the islet. */
export interface CabinLayout {
  /** World x of the centre of the floor. */
  readonly x: number
  /** Width across the gable end, which faces the water. */
  readonly width: number
  /** Depth from the gable on the water to the back wall on the rock. */
  readonly depth: number
  /** Height of the eaves above the floor. */
  readonly height: number
  /** Rotation about the vertical axis in radians. */
  readonly turn: number
  /** Brightness of each window (front left, front right, attic, then the side windows); 0 is dark. */
  readonly windows: readonly number[]
}

/** A cabin seated on the islet. */
export interface CabinSpec extends CabinLayout {
  /** World z of the centre of the floor. */
  readonly z: number
  /** Height of the floor above the water. */
  readonly floor: number
}

/** The row of cabins along the south edge of the islet. */
const LAYOUT: readonly CabinLayout[] = [
  { x: 91, width: 6, depth: 9, height: 3.2, turn: 0.07, windows: [1, 0.85, 0, 0.7, 0, 0, 0] },
  { x: 105.5, width: 6.6, depth: 10, height: 3.5, turn: -0.04, windows: [0, 1.1, 0.6, 0, 0.9, 0, 0] },
  { x: 120.5, width: 6, depth: 9, height: 3.1, turn: 0.1, windows: [0, 0, 0, 0, 0, 0, 0] },
  { x: 135.5, width: 7, depth: 11, height: 3.7, turn: -0.02, windows: [1.2, 1, 0.8, 0.8, 0.9, 0, 0.5] },
  { x: 151, width: 6, depth: 9, height: 3.2, turn: 0.12, windows: [0.9, 0, 0, 0, 0, 0.7, 0] },
]

/**
 * Highest rock under a strip across the cabin at a fraction of its depth.
 *
 * @param c - The cabin layout.
 * @param z - World z of the cabin centre.
 * @param k - Position along the depth, from -1 (back wall) to 1 (front gable).
 * @returns The height in metres.
 */
function rockUnder(c: CabinLayout, z: number, k: number): number {
  const x = c.x + Math.sin(c.turn) * c.depth / 2 * k
  const zk = z + Math.cos(c.turn) * c.depth / 2 * k
  let top = -Infinity
  for (let s = -1; s <= 1; s += 0.5) top = Math.max(top, isletHeight(x + Math.cos(c.turn) * c.width / 2 * s, zk - Math.sin(c.turn) * c.width / 2 * s))
  return top
}

/**
 * Seats a cabin at the edge of the islet: its back wall on rock about 2.6 m above the water, its
 * front over the water on stilts, and its floor just above the highest rock beneath it.
 *
 * @param c - The cabin layout.
 * @returns The seated cabin.
 */
export function seat(c: CabinLayout): CabinSpec {
  // Walk south from the middle of the islet until the back wall reaches the shore.
  let z = CABIN_ISLET.z
  while (z < CABIN_ISLET.z + 60 && rockUnder(c, z, -1) > 2.6) z += 0.25
  let floor = 1.8
  for (let k = -1; k <= 1; k += 0.25) floor = Math.max(floor, rockUnder(c, z, k) + 0.35)
  return { ...c, z, floor }
}

/** The cabins, seated on the islet. */
export const CABINS: readonly CabinSpec[] = LAYOUT.map(seat)

/** Falu red paint. */
const RED = new Color(0.36, 0.045, 0.035)
/** White trim. */
const WHITE = new Color(0.72, 0.72, 0.7)
/** Roofing felt. */
const ROOF = new Color(0.035, 0.035, 0.04)
/** Tarred wood of the stilts and the deck. */
const TAR = new Color(0.03, 0.025, 0.02)

/**
 * Paints every vertex of a geometry with one colour.
 *
 * @param geometry - Geometry to paint (non-indexed or indexed).
 * @param color - Linear colour.
 * @returns The same geometry.
 */
function paint(geometry: BufferGeometry, color: Color): BufferGeometry {
  geometry.deleteAttribute('uv')
  const count = geometry.getAttribute('position').count
  const colors = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) color.toArray(colors, i * 3)
  geometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
  return geometry.index ? geometry.toNonIndexed() : geometry
}

/**
 * A box from its size and centre, optionally rotated about z, painted.
 *
 * @param size - Width, height and depth.
 * @param centre - Centre.
 * @param color - Paint.
 * @param roll - Rotation about z in radians.
 * @returns The geometry.
 */
function box(size: readonly [number, number, number], centre: readonly [number, number, number], color: Color, roll = 0): BufferGeometry {
  const g = new BoxGeometry(size[0], size[1], size[2]).rotateZ(roll).translate(centre[0], centre[1], centre[2])
  return paint(g, color)
}

/**
 * The triangular gable wall above the eaves at one end of the cabin.
 *
 * @param width - Cabin width.
 * @param eaves - Height of the eaves.
 * @param rise - Height of the ridge above the eaves.
 * @param z - Position of the wall along the depth.
 * @param facing - +1 for the front gable, -1 for the back.
 * @returns The geometry.
 */
function gable(width: number, eaves: number, rise: number, z: number, facing: number): BufferGeometry {
  const w = width / 2
  const a = [-w, eaves, z]
  const b = [w, eaves, z]
  const c = [0, eaves + rise, z]
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(facing > 0 ? [...a, ...b, ...c] : [...b, ...a, ...c], 3))
  g.setAttribute('normal', new Float32BufferAttribute([0, 0, facing, 0, 0, facing, 0, 0, facing], 3))
  return paint(g, RED)
}

/** Geometry of one cabin in its own frame, and the positions of its lit windows. */
interface CabinParts {
  /** Walls, roof, trim, stilts. */
  readonly body: BufferGeometry
  /** Window panes with a per-vertex brightness in the colour. */
  readonly glass: BufferGeometry
  /** Points just outside each lit window, for the light on the snow. */
  readonly lamps: Vector3[]
}

/**
 * Builds one cabin around the origin: +z is the gable over the water, y = 0 the floor.
 *
 * @param spec - Cabin size and windows.
 * @returns Its parts.
 */
function cabin(spec: CabinSpec): CabinParts {
  const { width: w, depth: d, height: h, floor } = spec
  const pitch = 38 * Math.PI / 180
  const rise = (w / 2) * Math.tan(pitch)
  const overhang = 0.45
  const slope = (w / 2 + overhang) / Math.cos(pitch)
  const parts: BufferGeometry[] = [
    box([w, h, d], [0, h / 2, 0], RED),
    gable(w, h, rise, d / 2, 1),
    gable(w, h, rise, -d / 2, -1),
    // Two roof planes meeting at the ridge, with eaves overhanging the walls.
    box([slope, 0.16, d + 2 * overhang], [-(w / 2 + overhang) / 2 + 0.02, h + rise / 2 - overhang * Math.tan(pitch) / 2 + 0.1, 0], ROOF, pitch),
    box([slope, 0.16, d + 2 * overhang], [(w / 2 + overhang) / 2 - 0.02, h + rise / 2 - overhang * Math.tan(pitch) / 2 + 0.1, 0], ROOF, -pitch),
    // White bargeboards along the front gable and corner boards.
    box([slope, 0.22, 0.08], [-(w / 2 + overhang) / 2, h + rise / 2 - overhang * Math.tan(pitch) / 2 + 0.02, d / 2 + overhang + 0.02], WHITE, pitch),
    box([slope, 0.22, 0.08], [(w / 2 + overhang) / 2, h + rise / 2 - overhang * Math.tan(pitch) / 2 + 0.02, d / 2 + overhang + 0.02], WHITE, -pitch),
    // A deck under the floor, and the chimney.
    box([w + 0.4, 0.3, d + 0.4], [0, -0.15, 0], TAR),
    box([0.55, 1.1, 0.55], [w * 0.18, h + rise * 0.75, -d * 0.2], ROOF),
  ]
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) parts.push(box([0.16, h, 0.16], [sx * (w / 2 + 0.02), h / 2, sz * (d / 2 + 0.02)], WHITE))
  }
  // Stilts down to the water and the rock.
  for (const sx of [-1, 0, 1]) {
    for (const z of [d / 2 - 0.25, d / 6, -d / 6, -d / 2 + 0.25]) parts.push(box([0.24, floor + 2, 0.24], [sx * (w / 2 - 0.25), -(floor + 2) / 2, z], TAR))
  }

  // Windows: two on the front gable wall, one in the attic, two on each side wall.
  const panes: { centre: [number, number, number]; size: [number, number]; normal: [number, number, number] }[] = [
    { centre: [-w / 4, 1.55, d / 2], size: [0.9, 1.1], normal: [0, 0, 1] },
    { centre: [w / 4, 1.55, d / 2], size: [0.9, 1.1], normal: [0, 0, 1] },
    { centre: [0, h + rise * 0.38, d / 2], size: [0.6, 0.65], normal: [0, 0, 1] },
    { centre: [w / 2, 1.55, d / 4], size: [0.9, 1.1], normal: [1, 0, 0] },
    { centre: [w / 2, 1.55, -d / 4], size: [0.9, 1.1], normal: [1, 0, 0] },
    { centre: [-w / 2, 1.55, d / 4], size: [0.9, 1.1], normal: [-1, 0, 0] },
    { centre: [-w / 2, 1.55, -d / 4], size: [0.9, 1.1], normal: [-1, 0, 0] },
  ]
  const glass: BufferGeometry[] = []
  const lamps: Vector3[] = []
  panes.forEach((pane, i) => {
    const glow = spec.windows[i] ?? 0
    const [nx, , nz] = pane.normal
    const [cx, cy, cz] = pane.centre
    const across = nz !== 0 ? [pane.size[0], pane.size[1], 0.02] as const : [0.02, pane.size[1], pane.size[0]] as const
    // A white frame behind the pane, both standing a little proud of the wall.
    parts.push(box([across[0] + (nz !== 0 ? 0.24 : 0.04), across[1] + 0.24, across[2] + (nz !== 0 ? 0.04 : 0.24)], [cx + nx * 0.04, cy, cz + nz * 0.04], WHITE))
    const pane3 = box([across[0], across[1], across[2]], [cx + nx * 0.08, cy, cz + nz * 0.08], new Color(glow, glow, glow))
    glass.push(pane3)
    if (glow > 0) lamps.push(new Vector3(cx + nx * 1.2, cy - 0.3, cz + nz * 1.2))
  })
  return { body: mergeGeometries(parts), glass: mergeGeometries(glass), lamps }
}

/**
 * Places a cabin geometry in the world.
 *
 * @param geometry - Geometry in the cabin's frame.
 * @param spec - Placement.
 * @returns The same geometry, moved.
 */
function place(geometry: BufferGeometry, spec: CabinSpec): BufferGeometry {
  return geometry.rotateY(spec.turn).translate(spec.x, spec.floor, spec.z)
}

/** Result of {@link createCabins}. */
export interface Cabins {
  /** Bodies and windows of every cabin. */
  readonly group: Group
  /** World positions just outside every lit window. */
  readonly lamps: readonly Vector3[]
  /**
   * Gives the cabins the shore's light bake, so the islet's shadows and sky visibility fall on them.
   *
   * @param bake - The shore bake.
   * @param map - Its texture.
   */
  readonly useBake: (bake: LightBake, map: DataTexture) => void
}

/**
 * Builds all cabins as two meshes: painted bodies and glowing windows.
 *
 * @returns The cabins and their window lamps.
 */
export function createCabins(): Cabins {
  const bodies: BufferGeometry[] = []
  const panes: BufferGeometry[] = []
  const lamps: Vector3[] = []
  for (const spec of CABINS) {
    const parts = cabin(spec)
    bodies.push(place(parts.body, spec))
    panes.push(place(parts.glass, spec))
    for (const lamp of parts.lamps) lamps.push(lamp.applyAxisAngle(new Vector3(0, 1, 0), spec.turn).add(new Vector3(spec.x, spec.floor, spec.z)))
  }

  const moon: TslNode = vec3(MOON.x, MOON.y, MOON.z)
  const aurora: TslNode = vec3(AURORA_DIRECTION.x, AURORA_DIRECTION.y, AURORA_DIRECTION.z)
  const body = new MeshBasicNodeMaterial()
  const glass = new MeshBasicNodeMaterial()
  const group = new Group()
  group.add(new Mesh(mergeGeometries(bodies), body), new Mesh(mergeGeometries(panes), glass))

  /**
   * Shades the painted wood with an optional bake for shadows.
   *
   * @param shadow - Moon visibility node, 1 without a bake.
   * @returns The colour node.
   */
  const shade = (shadow: TslNode): TslNode => Fn(() => {
    const p = positionWorld.toVar()
    If(mirrorPass.greaterThan(0.5).and(p.y.lessThan(-0.02)), () => {
      Discard()
    })
    const n = normalWorld.normalize().toVar()
    const grain = fbm2(vec2(p.x.add(p.z).mul(3), p.y.mul(0.4))).mul(0.3).add(0.85)
    const paint = attribute('color', 'vec3').mul(grain)
    // Snow lies on the roofs and on every upward face.
    const snow = smoothstep(0.5, 0.75, n.y).mul(smoothstep(0.6, 1.6, p.y))
    const albedo = mix(paint, vec3(0.78, 0.82, 0.88), snow)
    const light = MOON_LIGHT.mul(max(dot(n, moon), 0)).mul(shadow)
      .add(SKY_LIGHT.mul(n.y.mul(0.5).add(0.5)))
      .add(AURORA_LIGHT.mul(max(dot(n, aurora), 0).mul(0.7).add(0.3)))
    // Lamplight from the window panes spills onto the walls just around them.
    const spill = LAMPLIGHT.mul(0.04).mul(smoothstep(4.5, 1, p.y))
    return albedo.mul(light.add(spill))
  })()
  body.colorNode = shade(1)
  glass.colorNode = Fn(() => {
    const glow = attribute('color', 'vec3').x
    // Curtains and frames break up the light a little.
    const p = positionWorld
    const bars = vec2(p.x.add(p.z).mul(2.2).fract().sub(0.5).abs(), p.y.mul(2.6).fract().sub(0.5).abs()).toVar()
    const mullion = smoothstep(0.02, 0.06, min(bars.x, bars.y))
    const warm = mix(vec3(0.012, 0.016, 0.024), LAMPLIGHT.mul(4.5), glow)
    return warm.mul(mullion.mul(0.5).add(0.5))
  })()

  return {
    group,
    lamps,
    useBake(bake: LightBake, map: DataTexture) {
      const uv = positionWorld.xz.sub(vec2(bake.origin[0], bake.origin[1])).div(vec2(bake.extent[0], bake.extent[1]))
      body.colorNode = shade(texture(map, uv).r)
      body.needsUpdate = true
    },
  }
}
