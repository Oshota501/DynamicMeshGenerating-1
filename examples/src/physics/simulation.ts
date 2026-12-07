/**
 * A small rigid ball simulation for the physics example. The library only reports contacts
 * ({@link Collidable.contactSphere}); gravity, restitution, rolling friction, ball to ball collisions
 * and integration with a fixed time step all live here, on the caller's side, as the issue asks.
 *
 * Plain numbers only (no three.js), so `npm test` can run it.
 */
import type { Collidable, Contact } from 'dynamic-mesh-generating'

/** A mutable 3D vector. */
export type Vec3 = [x: number, y: number, z: number]
/** A mutable unit quaternion `[x, y, z, w]`. */
export type Quat = [x: number, y: number, z: number, w: number]

/** One solid ball. */
export interface Ball {
  /** Centre in world coordinates. */
  readonly position: Vec3
  /** Linear velocity in scene units per second. */
  readonly velocity: Vec3
  /** Angular velocity in radians per second (axis times rate). */
  readonly angularVelocity: Vec3
  /** Orientation, used to draw the ball rolling. */
  readonly orientation: Quat
  /** Radius in scene units. */
  readonly radius: number
  /** Whether the ball touched the floor during the last step. */
  touching: boolean
}

/** Tunable constants of the simulation. */
export interface SimulationOptions {
  /** Gravity acceleration in world units per second squared. Defaults to `[0, -9.81, 0]`. */
  readonly gravity?: Vec3
  /** Fixed time step in seconds. Defaults to `1 / 120`. */
  readonly step?: number
  /** Coefficient of restitution for bounces on the floor. Defaults to `0.35`. */
  readonly restitution?: number
  /** Coulomb friction coefficient between a ball and the floor. Defaults to `0.6`. */
  readonly friction?: number
  /** Rolling resistance: fraction of the rolling speed lost per second. Defaults to `0.08`. */
  readonly rollingResistance?: number
  /** Most steps run by one {@link BallSimulation.advance} call, so a slow frame cannot stall the page. Defaults to `8`. */
  readonly maxStepsPerAdvance?: number
}

/** Below this approach speed a bounce does not rebound, so resting balls settle. */
const REST_SPEED = 0.25
/** Fraction of the penetration removed in one step. */
const POSITION_CORRECTION = 0.8

/**
 * Creates a ball at rest.
 *
 * @param position - Centre.
 * @param radius - Radius.
 * @param velocity - Optional initial velocity.
 * @returns The ball.
 */
export function createBall(position: Vec3, radius: number, velocity: Vec3 = [0, 0, 0]): Ball {
  return { position: [...position], velocity: [...velocity], angularVelocity: [0, 0, 0], orientation: [0, 0, 0, 1], radius, touching: false }
}

/**
 * Dot product.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a · b`.
 */
function dot(a: readonly number[], b: readonly number[]): number {
  return (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0)
}

/**
 * Cross product.
 *
 * @param a - First vector.
 * @param b - Second vector.
 * @returns `a × b`.
 */
function cross(a: readonly number[], b: readonly number[]): Vec3 {
  const [ax = 0, ay = 0, az = 0] = a
  const [bx = 0, by = 0, bz = 0] = b
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx]
}

/**
 * Adds `s * b` to `a` in place.
 *
 * @param a - Vector to change.
 * @param b - Vector to add.
 * @param s - Scale of `b`.
 */
function addScaled(a: Vec3, b: readonly number[], s: number): void {
  a[0] += (b[0] ?? 0) * s
  a[1] += (b[1] ?? 0) * s
  a[2] += (b[2] ?? 0) * s
}

/**
 * Advances a quaternion by an angular velocity over `dt` and renormalises it.
 *
 * @param q - Orientation, changed in place.
 * @param w - Angular velocity.
 * @param dt - Time step.
 */
function integrateOrientation(q: Quat, w: Vec3, dt: number): void {
  const [x, y, z, s] = q
  const h = dt / 2
  q[0] = x + h * (w[0] * s + w[1] * z - w[2] * y)
  q[1] = y + h * (w[1] * s + w[2] * x - w[0] * z)
  q[2] = z + h * (w[2] * s + w[0] * y - w[1] * x)
  q[3] = s - h * (w[0] * x + w[1] * y + w[2] * z)
  const len = Math.hypot(...q)
  for (let i = 0; i < 4; i++) q[i] = (q[i] ?? 0) / len
}

/**
 * Balls falling on, bouncing off and rolling over a {@link Collidable} floor, advanced with a fixed
 * time step. The floor's time is the simulation time, so pass the same time to the mesh's `tick()`.
 */
export class BallSimulation {
  /** The balls, in creation order. */
  readonly balls: Ball[] = []
  /** Simulation time in seconds: a whole number of fixed steps. */
  time: number
  /** Fixed step in seconds. */
  readonly step: number
  /** Floor to collide with. */
  private readonly floor: Collidable
  /** Gravity. */
  private readonly gravity: Vec3
  /** Restitution. */
  private readonly restitution: number
  /** Friction coefficient. */
  private readonly friction: number
  /** Rolling resistance per second. */
  private readonly rollingResistance: number
  /** Step budget per advance call. */
  private readonly maxSteps: number
  /** Real time not yet simulated. */
  private accumulator = 0

  /**
   * Creates an empty simulation.
   *
   * @param floor - The surface balls collide with.
   * @param options - Constants; see {@link SimulationOptions}.
   * @param startTime - Initial simulation time in seconds.
   */
  constructor(floor: Collidable, options: SimulationOptions = {}, startTime = 0) {
    this.floor = floor
    this.gravity = options.gravity ?? [0, -9.81, 0]
    this.step = options.step ?? 1 / 120
    this.restitution = options.restitution ?? 0.35
    this.friction = options.friction ?? 0.6
    this.rollingResistance = options.rollingResistance ?? 0.08
    this.maxSteps = options.maxStepsPerAdvance ?? 8
    this.time = startTime
  }

  /**
   * Runs as many fixed steps as fit into the elapsed real time (the remainder carries over).
   *
   * @param elapsedSeconds - Real time since the previous call.
   * @returns The number of steps run.
   */
  advance(elapsedSeconds: number): number {
    this.accumulator += Math.max(0, elapsedSeconds)
    let steps = 0
    while (this.accumulator >= this.step && steps < this.maxSteps) {
      this.stepOnce()
      this.accumulator -= this.step
      steps++
    }
    // Drop time we could not catch up with instead of spiralling.
    if (steps === this.maxSteps) this.accumulator = Math.min(this.accumulator, this.step)
    return steps
  }

  /**
   * Runs fixed steps until the simulation time reaches `timeSeconds`.
   *
   * @param timeSeconds - Target time.
   */
  runUntil(timeSeconds: number): void {
    while (this.time + this.step / 2 < timeSeconds) this.stepOnce()
  }

  /** Runs one fixed step: gravity, integration, ball to ball collisions, floor contacts. */
  stepOnce(): void {
    const dt = this.step
    const t = this.time + dt
    for (const ball of this.balls) {
      addScaled(ball.velocity, this.gravity, dt)
      addScaled(ball.position, ball.velocity, dt)
    }
    this.collideBalls()
    for (const ball of this.balls) {
      const contact = this.floor.contactSphere({ center: ball.position, radius: ball.radius }, t)
      ball.touching = contact !== null
      if (contact) this.resolveFloor(ball, contact)
      else {
        // Spin decays slowly in the air.
        for (let i = 0; i < 3; i++) ball.angularVelocity[i] = (ball.angularVelocity[i] ?? 0) * (1 - 0.02 * dt)
      }
      integrateOrientation(ball.orientation, ball.angularVelocity, dt)
    }
    this.time = t
  }

  /**
   * Separates a ball from the floor and applies the normal and friction impulses of a solid sphere.
   *
   * @param ball - The ball.
   * @param contact - Its contact with the floor.
   */
  private resolveFloor(ball: Ball, contact: Contact): void {
    const n = contact.normal
    addScaled(ball.position, n, contact.penetration * POSITION_CORRECTION)
    // Velocity of the ball relative to the moving surface.
    const rel: Vec3 = [
      ball.velocity[0] - contact.surfaceVelocity[0],
      ball.velocity[1] - contact.surfaceVelocity[1],
      ball.velocity[2] - contact.surfaceVelocity[2],
    ]
    const vn = dot(rel, n)
    let normalImpulse = 0 // per unit mass
    if (vn < 0) {
      const bounce = -vn > REST_SPEED ? this.restitution : 0
      normalImpulse = -(1 + bounce) * vn
      addScaled(ball.velocity, n, normalImpulse)
      addScaled(rel, n, normalImpulse)
    }
    // Slip of the contact point: v_rel + ω × (-r n), tangential part only.
    const arm: Vec3 = [-n[0] * ball.radius, -n[1] * ball.radius, -n[2] * ball.radius]
    const spin = cross(ball.angularVelocity, arm)
    const slip: Vec3 = [rel[0] + spin[0], rel[1] + spin[1], rel[2] + spin[2]]
    addScaled(slip, n, -dot(slip, n))
    const slipSpeed = Math.hypot(...slip)
    if (slipSpeed > 1e-9) {
      // For a solid sphere (I = 2/5 m r²) an impulse of 2/7 m |slip| stops the slip; Coulomb limits it.
      // Resting contact still needs friction against gravity's pull along the slope.
      const support = Math.max(normalImpulse, -dot(this.gravity, n) * this.step)
      const magnitude = Math.min((2 / 7) * slipSpeed, this.friction * support)
      const impulse: Vec3 = [(-slip[0] / slipSpeed) * magnitude, (-slip[1] / slipSpeed) * magnitude, (-slip[2] / slipSpeed) * magnitude]
      addScaled(ball.velocity, impulse, 1)
      // Δω = (arm × J) / I with I / m = 2/5 r².
      addScaled(ball.angularVelocity, cross(arm, impulse), 1 / ((2 / 5) * ball.radius * ball.radius))
    }
    // Rolling resistance on the motion relative to the surface.
    const damping = 1 - this.rollingResistance * this.step
    for (let i = 0; i < 3; i++) {
      const sv = contact.surfaceVelocity[i] ?? 0
      ball.velocity[i] = sv + ((ball.velocity[i] ?? 0) - sv) * damping
      ball.angularVelocity[i] = (ball.angularVelocity[i] ?? 0) * damping
    }
  }

  /** Separates overlapping balls and exchanges momentum along the line between their centres. */
  private collideBalls(): void {
    const balls = this.balls
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i] as Ball
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j] as Ball
        const d: Vec3 = [a.position[0] - b.position[0], a.position[1] - b.position[1], a.position[2] - b.position[2]]
        const dist = Math.hypot(...d)
        const overlap = a.radius + b.radius - dist
        if (overlap <= 0 || dist < 1e-9) continue
        const n: Vec3 = [d[0] / dist, d[1] / dist, d[2] / dist]
        const ma = a.radius ** 3
        const mb = b.radius ** 3
        const total = ma + mb
        addScaled(a.position, n, overlap * (mb / total))
        addScaled(b.position, n, -overlap * (ma / total))
        const vn = dot(a.velocity, n) - dot(b.velocity, n)
        if (vn >= 0) continue
        const j2 = (-(1 + 0.6) * vn) / (1 / ma + 1 / mb)
        addScaled(a.velocity, n, j2 / ma)
        addScaled(b.velocity, n, -j2 / mb)
      }
    }
  }
}
