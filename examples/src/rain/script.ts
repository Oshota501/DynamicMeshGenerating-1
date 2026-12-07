/**
 * The scripted part of the rain example: pairs of drops in which a fast drop surely catches up with
 * a slow one. Everything here is a closed-form function of time, so the CPU knows exactly where and
 * when each merge happens without reading anything back from the GPU, and a frozen time or a capture
 * shows the same frame as the live page.
 *
 * Each pair goes through three phases per loop:
 *
 * 1. **falling** – both drops are ordinary instances, the fast one above the slow one.
 * 2. **merging** – from the moment their surfaces are {@link BLEND_GAP} apart, both instances are
 *    hidden and a local `DynamicMeshGenerator.fromSdf()` mesh draws the two drops joined with a
 *    `smoothUnion`. The two lobes slide into their common centre of mass while their radii grow
 *    towards the radius of the merged volume, so the neck fills and the shape rounds into one drop.
 * 3. **merged** – the fast drop's instance takes over again with the merged radius and keeps falling
 *    (momentum is conserved, then weak gravity pulls it towards its new terminal speed) until it
 *    leaves the screen. The slow drop's instance stays hidden until the loop starts over.
 *
 * The pairs are offset by half a loop, so their merges never overlap and one local mesh serves both.
 *
 * @packageDocumentation
 */

import type { Bounds3, SdfNode, Vec3 } from 'dynamic-mesh-generating'

/** Weak gravity in scene units per second², so that merges are slow enough to follow by eye. */
export const GRAVITY = 0.5

/**
 * Terminal fall speed of a drop: bigger drops fall faster.
 *
 * @param radius - Drop radius in scene units.
 * @returns Speed in scene units per second.
 */
export function terminalSpeed(radius: number): number {
  return 0.25 + 4.5 * radius
}

/** One drop of a scripted pair. */
export interface ScriptedDrop {
  /** Radius in scene units. */
  readonly radius: number
  /** Constant fall speed before the merge, in scene units per second. */
  readonly speed: number
  /** Horizontal offset from the pair's x, so the hit is slightly off-centre. */
  readonly dx: number
}

/** The fast, larger drop that catches up from above. */
export const FAST_DROP: ScriptedDrop = Object.freeze({ radius: 0.13, speed: 0.85, dx: -0.03 })
/** The slow, smaller drop that is caught. */
export const SLOW_DROP: ScriptedDrop = Object.freeze({ radius: 0.08, speed: 0.3, dx: 0.035 })
/** Sideways drift of the scripted drops with the breeze, in scene units per second. */
export const DRIFT = 0.08
/** Gap between the two surfaces at which the local mesh takes over, also the initial blend radius. */
export const BLEND_GAP = 0.05
/** Seconds from the start of the merge until the two lobes have become one round drop. */
export const MERGE_TIME = 0.9
/** Length of one loop of a pair, in seconds. */
export const LOOP = 9.5
/** Seconds into each loop at which the merge starts. */
export const CONTACT_TIME = 7
/** Height of the slow drop's centre when the merge starts. */
export const CONTACT_HEIGHT = -0.3

/** Where and when a scripted pair plays. */
export interface HeroPair {
  /** Horizontal position. */
  readonly x: number
  /** Depth. The camera looks along `-z` from `z = 3.6`. */
  readonly z: number
  /** Time offset of the pair's loop, in seconds. */
  readonly offset: number
}

/** The two pairs, half a loop apart so that only one merges at a time. */
export const HERO_PAIRS: readonly HeroPair[] = Object.freeze([
  Object.freeze({ x: -0.45, z: 0, offset: 0 }),
  Object.freeze({ x: 0.55, z: -0.4, offset: LOOP / 2 }),
])

/** Phase of a pair within its loop. */
export type PairPhase = 'falling' | 'merging' | 'merged'

/** A sphere: centre, radius and velocity. */
export interface DropState {
  /** Centre in world space. */
  readonly centre: Vec3
  /** Radius in scene units. */
  readonly radius: number
  /** Velocity in scene units per second. */
  readonly velocity: Vec3
}

/** The state of one pair at one time. */
export interface PairState {
  /** Current phase. */
  readonly phase: PairPhase
  /** Seconds since the start of the current loop. */
  readonly local: number
  /** Index of the current loop; changes the pair's horizontal position slightly. */
  readonly loop: number
  /** Merge progress from 0 to 1; 0 before and 1 after the merge. */
  readonly progress: number
  /** Fast drop (falling), upper lobe (merging) or the merged drop (merged). */
  readonly fast: DropState
  /** Slow drop (falling), lower lobe (merging) or the merged drop (merged). */
  readonly slow: DropState
  /** Centre of mass of the pair, the origin of the local mesh. */
  readonly centre: Vec3
  /** Blend radius of the `smoothUnion` while merging. */
  readonly blend: number
}

/** Volumes (radius³) of the two drops and of the merged drop. */
const FAST_VOLUME = FAST_DROP.radius ** 3
/** See {@link FAST_VOLUME}. */
const SLOW_VOLUME = SLOW_DROP.radius ** 3
/** See {@link FAST_VOLUME}. */
const TOTAL_VOLUME = FAST_VOLUME + SLOW_VOLUME

/** Radius of the merged drop: the volume of both drops in one sphere. */
export const MERGED_RADIUS = Math.cbrt(TOTAL_VOLUME)

/** Distance between the two centres when the merge starts. */
const START_DISTANCE = FAST_DROP.radius + SLOW_DROP.radius + BLEND_GAP
/** Unit vector from the slow to the fast centre when the merge starts. */
const AXIS: Vec3 = (() => {
  const dx = FAST_DROP.dx - SLOW_DROP.dx
  const dy = Math.sqrt(START_DISTANCE ** 2 - dx ** 2)
  return [dx / START_DISTANCE, dy / START_DISTANCE, 0]
})()
/** Fall speed of the centre of mass right after the merge (momentum is conserved). */
const MERGED_START_SPEED = (FAST_VOLUME * FAST_DROP.speed + SLOW_VOLUME * SLOW_DROP.speed) / TOTAL_VOLUME
/** Terminal speed of the merged drop. */
const MERGED_TERMINAL = terminalSpeed(MERGED_RADIUS)
/**
 * Exponent of the separation curve `(1 - τ / MERGE_TIME)^n`, chosen so the lobes start closing at the
 * speed the drops approached each other with: the motion has no jolt when the merge begins.
 */
const SEPARATION_EXPONENT = Math.max(1.2, ((FAST_DROP.speed - SLOW_DROP.speed) * AXIS[1] * MERGE_TIME) / START_DISTANCE)

/**
 * Smallest local box that holds both lobes during the whole merge, plus a margin for the neck.
 * The lobes are farthest from the centre of mass when the merge starts.
 */
export const MERGE_BOUNDS: Bounds3 = (() => {
  const margin = 0.04
  const upper = (START_DISTANCE * SLOW_VOLUME) / TOTAL_VOLUME
  const lower = (START_DISTANCE * FAST_VOLUME) / TOTAL_VOLUME
  const halfX = Math.max(Math.abs(AXIS[0]) * upper + FAST_DROP.radius, Math.abs(AXIS[0]) * lower + SLOW_DROP.radius, MERGED_RADIUS) + margin
  const top = Math.max(AXIS[1] * upper + FAST_DROP.radius, MERGED_RADIUS) + margin
  const bottom = Math.max(AXIS[1] * lower + SLOW_DROP.radius, MERGED_RADIUS) + margin
  const halfZ = MERGED_RADIUS + margin
  return Object.freeze({ min: Object.freeze([-halfX, -bottom, -halfZ] as const), max: Object.freeze([halfX, top, halfZ] as const) })
})()

/** Target size of one cell of the local mesh, in scene units. */
const CELL_SIZE = 0.0125

/** Cells of the local mesh along X, Y and Z: about {@link CELL_SIZE} each. */
export const MERGE_CELLS: readonly [x: number, y: number, z: number] = Object.freeze(
  [0, 1, 2].map((a) => Math.ceil(((MERGE_BOUNDS.max[a] as number) - (MERGE_BOUNDS.min[a] as number)) / CELL_SIZE)) as [number, number, number],
)

/**
 * Adds two vectors, the second one scaled.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @param s - Scale of `b`.
 * @returns `a + b * s`.
 */
function add(a: Vec3, b: Vec3, s = 1): Vec3 {
  return [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s]
}

/**
 * Seconds into the current loop and the loop index of a pair.
 *
 * @param pair - The pair.
 * @param t - Scene time in seconds.
 * @returns Local time in `[0, LOOP)` and the loop index.
 */
function loopTime(pair: HeroPair, t: number): { local: number; loop: number } {
  const shifted = t + pair.offset
  const loop = Math.floor(shifted / LOOP)
  return { local: shifted - loop * LOOP, loop }
}

/**
 * Computes the state of a pair at a time.
 *
 * @param pair - The pair.
 * @param t - Scene time in seconds.
 * @returns Phase, drops, centre of mass and blend radius.
 */
export function pairState(pair: HeroPair, t: number): PairState {
  const { local, loop } = loopTime(pair, t)
  // Each loop plays a little to the side of the previous one.
  const x = pair.x + 0.12 * Math.sin(loop * 2.17 + pair.offset)
  // Positions are written for the moment of contact and moved back along the velocity.
  const slowAtContact: Vec3 = [x + SLOW_DROP.dx, CONTACT_HEIGHT, pair.z]
  const fastAtContact = add(slowAtContact, AXIS, START_DISTANCE)
  if (local < CONTACT_TIME) {
    const before = CONTACT_TIME - local
    const fastVelocity: Vec3 = [DRIFT, -FAST_DROP.speed, 0]
    const slowVelocity: Vec3 = [DRIFT, -SLOW_DROP.speed, 0]
    const fast: DropState = { centre: add(fastAtContact, fastVelocity, -before), radius: FAST_DROP.radius, velocity: fastVelocity }
    const slow: DropState = { centre: add(slowAtContact, slowVelocity, -before), radius: SLOW_DROP.radius, velocity: slowVelocity }
    const centre = add(add([0, 0, 0], fast.centre, FAST_VOLUME / TOTAL_VOLUME), slow.centre, SLOW_VOLUME / TOTAL_VOLUME)
    return { phase: 'falling', local, loop, progress: 0, fast, slow, centre, blend: BLEND_GAP }
  }

  // After contact the centre of mass keeps the momentum, then relaxes towards the new terminal speed.
  const tau = local - CONTACT_TIME
  const relax = MERGED_TERMINAL / GRAVITY
  const decay = Math.exp(-tau / relax)
  const fallen = MERGED_TERMINAL * tau + (MERGED_START_SPEED - MERGED_TERMINAL) * relax * (1 - decay)
  const speed = MERGED_TERMINAL + (MERGED_START_SPEED - MERGED_TERMINAL) * decay
  const startCentre = add(add([0, 0, 0], fastAtContact, FAST_VOLUME / TOTAL_VOLUME), slowAtContact, SLOW_VOLUME / TOTAL_VOLUME)
  const centre = add(startCentre, [DRIFT * tau, -fallen, 0])
  const velocity: Vec3 = [DRIFT, -speed, 0]

  if (tau >= MERGE_TIME) {
    const merged: DropState = { centre, radius: MERGED_RADIUS, velocity }
    return { phase: 'merged', local, loop, progress: 1, fast: merged, slow: merged, centre, blend: 1e-3 }
  }

  const progress = tau / MERGE_TIME
  const remaining = (1 - progress) ** SEPARATION_EXPONENT
  const closing = (SEPARATION_EXPONENT / MERGE_TIME) * (1 - progress) ** (SEPARATION_EXPONENT - 1) * START_DISTANCE
  const fastOffset = (START_DISTANCE * remaining * SLOW_VOLUME) / TOTAL_VOLUME
  const slowOffset = (START_DISTANCE * remaining * FAST_VOLUME) / TOTAL_VOLUME
  const fast: DropState = {
    centre: add(centre, AXIS, fastOffset),
    radius: MERGED_RADIUS + (FAST_DROP.radius - MERGED_RADIUS) * remaining,
    velocity: add(velocity, AXIS, (-closing * SLOW_VOLUME) / TOTAL_VOLUME),
  }
  const slow: DropState = {
    centre: add(centre, AXIS, -slowOffset),
    radius: MERGED_RADIUS + (SLOW_DROP.radius - MERGED_RADIUS) * remaining,
    velocity: add(velocity, AXIS, (closing * FAST_VOLUME) / TOTAL_VOLUME),
  }
  // A wider blend in the middle of the merge gives the thick neck of surface tension; it shrinks to
  // almost nothing at the end, where both lobes coincide and the union must equal one sphere.
  const blend = Math.max(1e-3, (BLEND_GAP + 0.12 * progress) * (1 - progress) ** 0.7)
  return { phase: 'merging', local, loop, progress, fast, slow, centre, blend }
}

/**
 * The SDF drawn by the local mesh while a pair merges, in the mesh's local space (origin at the
 * pair's centre of mass). The tree always has the same structure, so updating the mesh with it only
 * changes uniforms.
 *
 * @param state - A pair state.
 * @returns Two spheres joined with a `smoothUnion`.
 */
export function mergeField(state: PairState): SdfNode {
  const local = (drop: DropState): Vec3 => add(drop.centre, state.centre, -1)
  return {
    kind: 'smoothUnion',
    radius: state.blend,
    a: { kind: 'transform', translation: local(state.fast), child: { kind: 'sphere', radius: state.fast.radius } },
    b: { kind: 'transform', translation: local(state.slow), child: { kind: 'sphere', radius: state.slow.radius } },
  }
}
