/**
 * Deterministic placement of the forest's trees on the CPU: where they stand, which species, how
 * big, and the per-tree values that make every tree sway a little differently. Free of the DOM and
 * of WebGPU so it can be unit tested.
 *
 * @packageDocumentation
 */

import { fractalNoise, hashLattice, smoothstep } from '../grassland/noise.js'
import { forestHeight, forestSlope } from './terrain.js'

/** Species index stored in the `species` attribute. */
export const CONIFER = 0
/** See {@link CONIFER}. */
export const BROADLEAF = 1

/** Per-tree data for `DynamicInstances`, `count` entries each. */
export interface TreePlacement {
  /** Number of trees placed. */
  readonly count: number
  /** `x, 0, z` per tree; the GPU sets `y` from the terrain. */
  readonly positions: Float32Array
  /** Per-axis scale per tree: crown width, height, crown width in metres (the models are one unit tall). */
  readonly scales: Float32Array
  /** Rotation about +Y per tree as a quaternion. */
  readonly orientations: Float32Array
  /** {@link CONIFER} or {@link BROADLEAF} per tree. */
  readonly species: Float32Array
  /** Sway phase in radians per tree. */
  readonly phases: Float32Array
  /** Natural sway frequency in radians per second per tree. */
  readonly stiffness: Float32Array
  /** Bend in radians at full wind per tree. */
  readonly response: Float32Array
  /** Colour multiplier per tree (`r, g, b`). */
  readonly tints: Float32Array
  /** Trees per species: `[conifers, broadleaves]`. */
  readonly perSpecies: readonly [number, number]
}

/** Half the side of the planted square in metres. */
const PLANTED_HALF = 232
/** Centre and radius in metres of the clearing in front of the starting view. */
const CLEARING = { x: 38, z: 92, radius: 34 }

/**
 * Probability that a tree grows at a point: forest patches with clearings, no trees on steep
 * slopes or in the foreground clearing.
 *
 * @param x - World x in metres.
 * @param z - World z in metres.
 * @returns Probability from 0 to 1.
 */
export function forestDensity(x: number, z: number): number {
  const patches = smoothstep(-0.12, 0.18, fractalNoise(x / 95, z / 95, 3, 41))
  const clearing = smoothstep(CLEARING.radius * 0.7, CLEARING.radius, Math.hypot(x - CLEARING.x, z - CLEARING.z))
  const flat = 1 - smoothstep(0.25, 0.4, forestSlope(x, z))
  const inside = 1 - smoothstep(222, 234, Math.max(Math.abs(x), Math.abs(z)))
  return (0.15 + 0.85 * patches) * clearing * flat * inside
}

/**
 * Places up to `count` trees. The same count always gives the same forest.
 *
 * @param count - Requested number of trees, a positive integer.
 * @returns The placement; `count` is smaller than requested only when the ground has no more room.
 */
export function placeTrees(count: number): TreePlacement {
  const area = (2 * PLANTED_HALF) ** 2
  // Expected share of grid cells that get a tree; refined below when it is too optimistic.
  let cell = Math.sqrt((area * 0.42) / count)
  let candidates: { x: number; z: number; key: number }[] = []
  for (let attempt = 0; attempt < 8; attempt++) {
    candidates = []
    const cells = Math.floor((2 * PLANTED_HALF) / cell)
    for (let row = 0; row < cells; row++) {
      for (let col = 0; col < cells; col++) {
        const x = -PLANTED_HALF + (col + 0.15 + 0.7 * hashLattice(col, row, 1)) * cell
        const z = -PLANTED_HALF + (row + 0.15 + 0.7 * hashLattice(col, row, 2)) * cell
        if (hashLattice(col, row, 3) < forestDensity(x, z)) candidates.push({ x, z, key: hashLattice(col, row, 4) })
      }
    }
    if (candidates.length >= count || cell < 0.8) break
    cell *= Math.sqrt(Math.max(0.25, candidates.length / count)) * 0.95
  }
  // A random subset, so thinning keeps the patches' shape.
  candidates.sort((a, b) => a.key - b.key)
  const placed = candidates.slice(0, count)
  const n = placed.length
  const result = {
    count: n,
    positions: new Float32Array(n * 3),
    scales: new Float32Array(n * 3),
    orientations: new Float32Array(n * 4),
    species: new Float32Array(n),
    phases: new Float32Array(n),
    stiffness: new Float32Array(n),
    response: new Float32Array(n),
    tints: new Float32Array(n * 3),
  }
  const perSpecies: [number, number] = [0, 0]
  placed.forEach(({ x, z }, i) => {
    const r = (k: number): number => hashLattice(Math.floor(x * 97), Math.floor(z * 89), 10 + k)
    // Conifers take the higher ground, broadleaves the valley, mixed at the boundary.
    const highland = 0.15 + 0.75 * smoothstep(0, 30, forestHeight(x, z)) + 0.45 * fractalNoise(x / 55, z / 55, 2, 77)
    const species = r(0) < highland ? CONIFER : BROADLEAF
    perSpecies[species] += 1
    const height = species === CONIFER ? 11 + 10 * r(1) : 8 + 6 * r(1)
    const width = height * (species === CONIFER ? 0.85 + 0.3 * r(2) : 0.9 + 0.35 * r(2))
    result.positions.set([x, 0, z], i * 3)
    result.scales.set([width, height, width * (0.9 + 0.2 * r(3))], i * 3)
    const angle = r(4) * Math.PI * 2
    result.orientations.set([0, Math.sin(angle / 2), 0, Math.cos(angle / 2)], i * 4)
    result.species[i] = species
    result.phases[i] = r(5) * Math.PI * 2
    // Taller trees sway more slowly; broadleaves catch more wind than conifers.
    const frequency = (species === CONIFER ? 0.42 : 0.55) * (14 / height) * (0.85 + 0.3 * r(6))
    result.stiffness[i] = 2 * Math.PI * frequency
    result.response[i] = (species === CONIFER ? 0.055 : 0.085) * (0.8 + 0.4 * r(7))
    const shade = 0.8 + 0.4 * r(8)
    const autumn = species === BROADLEAF && r(9) < 0.08
    const tint = autumn ? [1.9, 1.15, 0.45] : species === CONIFER ? [shade * 0.95, shade, shade * (0.95 + 0.15 * r(10))] : [shade * (0.9 + 0.25 * r(10)), shade, shade * 0.9]
    result.tints.set(tint, i * 3)
  })
  return { ...result, perSpecies }
}
