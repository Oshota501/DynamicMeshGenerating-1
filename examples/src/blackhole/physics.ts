/**
 * Schwarzschild black hole physics shared by the GPU ray tracer and its CPU reference.
 *
 * Units: lengths are in Schwarzschild radii (`r_s = 2GM/c² = 1`), time in `r_s / c`.
 * Light travels in a plane through the hole. With `u = 1 / r` and the polar angle `φ` in that plane,
 * the orbit obeys `d²u/dφ² = -u + (3/2) u²`. The GPU shader in `tracer.ts` integrates the same
 * equation with the same step rule as {@link traceOrbit}; the unit tests check this CPU version
 * against known results (weak field deflection, critical impact parameter, shadow size).
 *
 * @packageDocumentation
 */

/** Radius of the photon sphere, where light can circle the hole: `1.5 r_s`. */
export const PHOTON_SPHERE_RADIUS = 1.5

/** Critical impact parameter `b_c = (3√3 / 2) r_s`. Light with a smaller impact parameter falls in. */
export const CRITICAL_IMPACT_PARAMETER = (3 * Math.sqrt(3)) / 2

/** Innermost stable circular orbit `r = 3 r_s`, the inner edge of a thin accretion disk. */
export const ISCO_RADIUS = 3

/** Largest polar angle a ray is followed for, in radians. Rays still circling after this are treated as captured. */
export const MAX_ORBIT_ANGLE = 5 * Math.PI

/** Upper bound on integration steps per ray, shared with the shader loop. */
export const MAX_STEPS = 900

/**
 * Right hand side of the orbit equation: `d²u/dφ² = -u + 1.5 u²`.
 *
 * @param u - Inverse radius `1 / r`.
 * @returns The second derivative of `u` with respect to `φ`.
 */
export function orbitAcceleration(u: number): number {
  return -u + 1.5 * u * u
}

/**
 * Integration step in `φ`. Steps are long far from the hole, where the orbit is almost a straight
 * line, and short near the photon sphere (`u ≈ 2/3`), where small errors grow quickly.
 * Steep orbits (large `|du/dφ|`) also get short steps.
 *
 * @param u - Inverse radius.
 * @param du - `du/dφ`.
 * @returns Step length in radians.
 */
export function orbitStep(u: number, du: number): number {
  return Math.min(0.12 / (1 + 12 * u * u), 0.08 / Math.max(Math.abs(du), 1e-3))
}

/**
 * Impact parameter of a ray leaving a static observer.
 *
 * @param observerRadius - Observer distance from the hole in `r_s`, larger than 1.
 * @param sinAlpha - Sine of the angle between the ray and the radial direction, measured by the observer.
 * @returns The impact parameter `b = r sin α / sqrt(1 - 1/r)` in `r_s`.
 */
export function impactParameter(observerRadius: number, sinAlpha: number): number {
  return (observerRadius * sinAlpha) / Math.sqrt(1 - 1 / observerRadius)
}

/**
 * Angular radius of the black hole shadow seen by a static observer.
 *
 * @param observerRadius - Observer distance from the hole in `r_s`, larger than the photon sphere.
 * @returns Angle in radians between the direction to the hole and the edge of the shadow.
 */
export function shadowAngularRadius(observerRadius: number): number {
  return Math.asin((CRITICAL_IMPACT_PARAMETER * Math.sqrt(1 - 1 / observerRadius)) / observerRadius)
}

/**
 * Initial `du/dφ` of a ray that leaves the observer at angle `α` from the outward radial direction.
 * Follows from `(du/dφ)² = 1/b² - u²(1 - u)`; positive means the ray moves inwards.
 *
 * @param observerRadius - Observer distance in `r_s`.
 * @param cosAlpha - Cosine of the angle from the outward radial direction.
 * @param sinAlpha - Sine of the same angle, clamped away from zero by the caller.
 * @returns `du/dφ` at the observer.
 */
export function initialSlope(observerRadius: number, cosAlpha: number, sinAlpha: number): number {
  const u0 = 1 / observerRadius
  return (-u0 * Math.sqrt(1 - u0) * cosAlpha) / sinAlpha
}

/** How a traced ray ended. */
export type OrbitFate = 'captured' | 'escaped' | 'trapped'

/** Result of {@link traceOrbit}. */
export interface OrbitResult {
  /** `captured` fell below `r_s`, `escaped` reached infinity, `trapped` was still circling at {@link MAX_ORBIT_ANGLE}. */
  readonly fate: OrbitFate
  /** Polar angle at which an escaping ray reaches infinity, `NaN` otherwise. */
  readonly escapeAngle: number
  /** Radii at the requested crossing angles that the ray reached, in order. */
  readonly crossingRadii: readonly number[]
}

/**
 * Cubic Hermite interpolation of `u` inside one step.
 *
 * @param s - Fraction of the step, from 0 to 1.
 * @param h - Step length.
 * @param u0 - `u` at the start.
 * @param v0 - `du/dφ` at the start.
 * @param u1 - `u` at the end.
 * @param v1 - `du/dφ` at the end.
 * @returns Interpolated `u`.
 */
export function hermite(s: number, h: number, u0: number, v0: number, u1: number, v1: number): number {
  const s2 = s * s
  const s3 = s2 * s
  return (2 * s3 - 3 * s2 + 1) * u0 + (s3 - 2 * s2 + s) * h * v0 + (-2 * s3 + 3 * s2) * u1 + (s3 - s2) * h * v1
}

/**
 * Follows a light ray backwards from a static observer with fourth order Runge-Kutta in `φ`.
 * This is the CPU reference of the shader loop in `tracer.ts`.
 *
 * @param observerRadius - Observer distance in `r_s`, larger than 1.
 * @param cosAlpha - Cosine of the angle between the ray and the outward radial direction.
 * @param firstCrossing - Polar angle of the first disk plane crossing in `[0, π)`; further crossings follow every `π`. Pass `NaN` to skip.
 * @returns How the ray ended, its escape angle and the radii at the crossings.
 */
export function traceOrbit(observerRadius: number, cosAlpha: number, firstCrossing = Number.NaN): OrbitResult {
  const sinAlpha = Math.max(Math.sqrt(Math.max(1 - cosAlpha * cosAlpha, 0)), 1e-5)
  let u = 1 / observerRadius
  let v = initialSlope(observerRadius, cosAlpha, sinAlpha)
  let phi = 0
  let nextCrossing = firstCrossing
  const crossingRadii: number[] = []
  for (let i = 0; i < MAX_STEPS; i++) {
    const h = orbitStep(u, v)
    const k1u = v
    const k1v = orbitAcceleration(u)
    const k2u = v + 0.5 * h * k1v
    const k2v = orbitAcceleration(u + 0.5 * h * k1u)
    const k3u = v + 0.5 * h * k2v
    const k3v = orbitAcceleration(u + 0.5 * h * k2u)
    const k4u = v + h * k3v
    const k4v = orbitAcceleration(u + h * k3u)
    const u1 = u + (h / 6) * (k1u + 2 * k2u + 2 * k3u + k4u)
    const v1 = v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v)
    if (nextCrossing <= phi + h) {
      const uc = hermite((nextCrossing - phi) / h, h, u, v, u1, v1)
      if (uc > 0 && uc < 1) crossingRadii.push(1 / uc)
      nextCrossing += Math.PI
    }
    if (u1 >= 1) return { fate: 'captured', escapeAngle: Number.NaN, crossingRadii }
    if (u1 <= 0) return { fate: 'escaped', escapeAngle: phi + (h * u) / (u - u1), crossingRadii }
    u = u1
    v = v1
    phi += h
    if (phi > MAX_ORBIT_ANGLE) break
  }
  return { fate: 'trapped', escapeAngle: Number.NaN, crossingRadii }
}

/**
 * Angular velocity of a circular (Keplerian) orbit, `dφ/dt = sqrt(M / r³)` with `M = 1/2`.
 *
 * @param r - Orbit radius in `r_s`.
 * @returns Angular velocity in radians per `r_s / c`.
 */
export function keplerAngularVelocity(r: number): number {
  return Math.sqrt(0.5 / (r * r * r))
}

/**
 * Frequency ratio `g = ν_observed / ν_emitted` for light from disk gas on a circular orbit,
 * seen by a static observer. Combines the gravitational redshift and the Doppler shift.
 *
 * @param r - Emission radius in `r_s`, larger than the photon sphere.
 * @param angularMomentum - Photon angular momentum about the disk axis per unit energy, positive when the photon moves with the gas.
 * @param observerRadius - Observer distance in `r_s`.
 * @returns The ratio `g`; above 1 is a blueshift.
 */
export function diskRedshiftFactor(r: number, angularMomentum: number, observerRadius: number): number {
  const ut = 1 / Math.sqrt(1 - 1.5 / r)
  return 1 / (ut * (1 - keplerAngularVelocity(r) * angularMomentum) * Math.sqrt(1 - 1 / observerRadius))
}

/**
 * Relative temperature of a thin disk (Shakura-Sunyaev / Novikov-Thorne profile without relativistic corrections):
 * `T ∝ r^(-3/4) (1 - sqrt(r_in / r))^(1/4)`, normalised so the hottest ring is 1.
 *
 * @param r - Radius in `r_s`.
 * @param innerRadius - Inner edge of the disk in `r_s`.
 * @returns Temperature relative to the peak, 0 at and inside the inner edge.
 */
export function diskTemperature(r: number, innerRadius = ISCO_RADIUS): number {
  if (r <= innerRadius) return 0
  const peakRadius = (49 / 36) * innerRadius
  /**
   * Unnormalised temperature profile.
   *
   * @param x - Radius in `r_s`.
   * @returns `x^(-3/4) (1 - sqrt(r_in / x))^(1/4)`.
   */
  const profile = (x: number): number => x ** -0.75 * (1 - Math.sqrt(innerRadius / x)) ** 0.25
  return profile(r) / profile(peakRadius)
}
