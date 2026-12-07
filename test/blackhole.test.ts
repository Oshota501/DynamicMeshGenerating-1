/**
 * Checks the light bending used by the black hole example against known Schwarzschild results.
 * The GPU shader in `examples/src/blackhole/tracer.ts` runs the same integrator as `traceOrbit`.
 */
import { describe, expect, it } from 'vitest'
import {
  CRITICAL_IMPACT_PARAMETER,
  ISCO_RADIUS,
  diskRedshiftFactor,
  diskTemperature,
  impactParameter,
  shadowAngularRadius,
  traceOrbit,
} from '../examples/src/blackhole/physics.js'
import { traceRay, type Vector3Tuple } from '../examples/src/blackhole/reference.js'

/**
 * Cosine of the angle from the outward radial direction for a ray with impact parameter `b`
 * that starts moving inwards.
 *
 * @param observerRadius - Observer distance in `r_s`.
 * @param b - Impact parameter in `r_s`.
 * @returns The cosine, negative because the ray points inwards.
 */
function inwardCos(observerRadius: number, b: number): number {
  const sin = (b * Math.sqrt(1 - 1 / observerRadius)) / observerRadius
  return -Math.sqrt(1 - sin * sin)
}

describe('traceOrbit', () => {
  it('matches the weak field deflection 2 r_s / b + (15π/16) (r_s / b)²', () => {
    const observerRadius = 1e5
    for (const b of [30, 60, 120]) {
      const result = traceOrbit(observerRadius, inwardCos(observerRadius, b))
      expect(result.fate).toBe('escaped')
      // A straight line from the observer reaches infinity at φ = π/2 + arccos(b / r).
      const straight = Math.PI / 2 + Math.acos(b / observerRadius)
      const deflection = result.escapeAngle - straight
      const expected = 2 / b + ((15 * Math.PI) / 16) / (b * b)
      expect(Math.abs(deflection - expected) / expected).toBeLessThan(0.01)
    }
  })

  it('captures rays just inside the critical impact parameter and lets those just outside escape', () => {
    const observerRadius = 1000
    expect(traceOrbit(observerRadius, inwardCos(observerRadius, CRITICAL_IMPACT_PARAMETER * 0.999)).fate).toBe('captured')
    const outside = traceOrbit(observerRadius, inwardCos(observerRadius, CRITICAL_IMPACT_PARAMETER * 1.001))
    expect(outside.fate).toBe('escaped')
    // Close to the critical value the ray circles the photon sphere before leaving: deflection above 2π.
    expect(outside.escapeAngle).toBeGreaterThan(2 * Math.PI)
  })

  it('puts the shadow edge at the analytic angular radius for a nearby observer', () => {
    const observerRadius = 28
    const edge = shadowAngularRadius(observerRadius)
    expect(traceOrbit(observerRadius, -Math.cos(edge * 0.995)).fate).toBe('captured')
    expect(traceOrbit(observerRadius, -Math.cos(edge * 1.005)).fate).toBe('escaped')
    expect(impactParameter(observerRadius, Math.sin(edge))).toBeCloseTo(CRITICAL_IMPACT_PARAMETER, 9)
  })

  it('lets outward rays escape almost undeflected', () => {
    const result = traceOrbit(28, 1)
    expect(result.fate).toBe('escaped')
    expect(result.escapeAngle).toBeLessThan(1e-3)
  })
})

describe('traceRay', () => {
  it('bends a ray aimed past the top of the hole down onto the far side of the disk', () => {
    // Camera 8° above the disk plane. A straight line through this direction passes above the hole
    // and never meets the disk; the bent ray hits the far side, which is why the disk appears above the shadow.
    const camera: Vector3Tuple = [0, 28 * Math.sin((8 * Math.PI) / 180), 28 * Math.cos((8 * Math.PI) / 180)]
    const toHole = camera.map((c) => -c / 28) as unknown as Vector3Tuple
    const up: Vector3Tuple = [0, Math.cos((8 * Math.PI) / 180), -Math.sin((8 * Math.PI) / 180)]
    const angle = 0.17 // radians above the hole, outside the shadow (≈0.093 rad)
    const dir: Vector3Tuple = [0, toHole[1] * Math.cos(angle) + up[1] * Math.sin(angle), toHole[2] * Math.cos(angle) + up[2] * Math.sin(angle)]
    const hit = traceRay(camera, dir, ISCO_RADIUS, 12)
    expect(hit.diskHits.length).toBeGreaterThan(0)
    const first = hit.diskHits[0]
    expect(first).toBeDefined()
    // The hit is behind the hole (negative z) on the disk plane.
    expect(first?.point[2]).toBeLessThan(0)
    expect(Math.abs(first?.point[1] ?? 1)).toBeLessThan(1e-6)
  })

  it('hits the disk close to where a straight line would when the hole is far away', () => {
    const camera: Vector3Tuple = [40, 6, 0]
    const target: Vector3Tuple = [36, 0, 0]
    const d = target.map((t, i) => t - (camera[i] as number))
    const len = Math.hypot(...d)
    const hit = traceRay(camera, d.map((x) => x / len) as unknown as Vector3Tuple, 3, 50)
    const first = hit.diskHits[0]
    expect(first).toBeDefined()
    expect(Math.hypot(first?.point[0] ?? 0, first?.point[2] ?? 0)).toBeCloseTo(36, 0)
  })
})

describe('disk emission', () => {
  it('blueshifts gas moving towards the observer and redshifts gas moving away', () => {
    const b = 8
    expect(diskRedshiftFactor(6, b, 28)).toBeGreaterThan(1)
    expect(diskRedshiftFactor(6, -b, 28)).toBeLessThan(1)
    // Light emitted sideways is still redshifted by gravity and time dilation.
    expect(diskRedshiftFactor(6, 0, 1e9)).toBeCloseTo(Math.sqrt(1 - 1.5 / 6), 9)
  })

  it('peaks at 49/36 of the inner radius and vanishes at the inner edge', () => {
    expect(diskTemperature(ISCO_RADIUS)).toBe(0)
    expect(diskTemperature((49 / 36) * ISCO_RADIUS)).toBeCloseTo(1, 12)
    expect(diskTemperature(4.2)).toBeLessThan(1)
    expect(diskTemperature(3.9)).toBeLessThan(1)
  })
})
