/**
 * Checks the fixed time step ball simulation of the physics example against the library collider:
 * balls roll down slopes, rest on a still floor and are lifted by a rising wave.
 */
import { describe, expect, it } from 'vitest'
import { DynamicMeshCollider, evaluateHeight, validateHeightProfile, type HeightProfile } from '../src/index.js'
import { BallSimulation, createBall } from '../examples/src/physics/simulation.js'
import { floorProfile, floorSurface } from '../examples/src/physics/floor.js'

/** A plane tilted down towards +x: height = -0.3 x. */
const tilted: HeightProfile = {
  waves: [],
  heightMap: { resolution: [2, 2], origin: [-10, -10], size: [20, 20], samples: [3, -3, 3, -3] },
}

describe('physics example simulation', () => {
  it('lets a dropped ball settle on a flat floor', () => {
    const floor = new DynamicMeshCollider({ surface: { orientation: 'xz', size: [20, 20], segments: [1, 1] }, profile: { waves: [] } })
    const sim = new BallSimulation(floor)
    const ball = createBall([0, 2, 0], 0.4)
    sim.balls.push(ball)
    sim.runUntil(4)
    expect(ball.position[1]).toBeCloseTo(0.4, 2)
    expect(Math.hypot(...ball.velocity)).toBeLessThan(0.05)
    expect(ball.touching).toBe(true)
  })

  it('rolls a ball down a slope without slipping', () => {
    const floor = new DynamicMeshCollider({ surface: { orientation: 'xz', size: [20, 20], segments: [1, 1] }, profile: tilted })
    const sim = new BallSimulation(floor, { rollingResistance: 0 })
    const ball = createBall([0, 0.45, 0], 0.4)
    sim.balls.push(ball)
    sim.runUntil(1.5)
    expect(ball.position[0]).toBeGreaterThan(1)
    expect(Math.abs(ball.position[2])).toBeLessThan(1e-9)
    // A rolling solid sphere accelerates at 5/7 g sinθ along the slope.
    const sin = 0.3 / Math.hypot(1, 0.3)
    const speed = Math.hypot(...ball.velocity)
    expect(speed).toBeGreaterThan((5 / 7) * 9.81 * sin * 1.5 * 0.9)
    expect(speed).toBeLessThan((5 / 7) * 9.81 * sin * 1.5 * 1.1)
    // Rolling: |ω| r equals the speed and the spin axis is horizontal, across the slope.
    expect(Math.hypot(...ball.angularVelocity) * ball.radius).toBeCloseTo(speed, 1)
    expect(ball.angularVelocity[2]).toBeLessThan(0)
  })

  it('is lifted by a rising wave', () => {
    const swell = validateHeightProfile({ waves: [{ amplitude: 0.5, wavelength: 30, direction: [1, 0], speed: 3, phase: -Math.PI / 2 }] })
    const floor = new DynamicMeshCollider({ surface: { orientation: 'xz', size: [80, 80], segments: [1, 1] }, profile: swell })
    const sim = new BallSimulation(floor)
    // Start in a trough; a long swell whose crest arrives after half a period (5 s) and rises 1 unit above it.
    const h0 = evaluateHeight(swell, 0, 0, 0)
    const ball = createBall([0, h0 + 0.3, 0], 0.3)
    sim.balls.push(ball)
    sim.runUntil(0.2)
    const y0 = ball.position[1]
    let maxUp = 0
    let maxY = y0
    while (sim.time < 5) {
      sim.stepOnce()
      maxUp = Math.max(maxUp, ball.velocity[1])
      maxY = Math.max(maxY, ball.position[1])
    }
    expect(maxUp).toBeGreaterThan(0.15)
    expect(maxY - y0).toBeGreaterThan(0.6)
  })

  it('keeps the example floor balls inside the bowl over 20 seconds', () => {
    const floor = new DynamicMeshCollider({ surface: floorSurface, profile: floorProfile })
    const sim = new BallSimulation(floor)
    for (let i = 0; i < 12; i++) sim.balls.push(createBall([((i % 4) - 1.5) * 2, 3 + i * 0.3, (Math.floor(i / 4) - 1) * 2], 0.35))
    sim.runUntil(20)
    for (const ball of sim.balls) {
      expect(Number.isFinite(ball.position[1])).toBe(true)
      expect(Math.max(Math.abs(ball.position[0]), Math.abs(ball.position[2]))).toBeLessThan(8)
      expect(ball.position[1]).toBeGreaterThan(-1)
    }
    expect(sim.balls.filter((b) => b.touching).length).toBeGreaterThan(8)
  })
})
