/**
 * Unit tests for the tetrahedral decomposition used by the SDF mesher.
 */
import { describe, expect, it } from 'vitest'
import { TETRAHEDRA } from '../src/sdf-mesh/marching-tetrahedra.js'

/**
 * Signed volume of a tetrahedron given by cube corner ids `x + 2y + 4z`.
 *
 * @param tet - Corner ids.
 * @returns Six times the signed volume.
 */
function volume6(tet: readonly number[]): number {
  const p = tet.map((c) => [c & 1, (c >> 1) & 1, (c >> 2) & 1])
  const [a, b, c, d] = p as [number[], number[], number[], number[]]
  const u = b.map((v, i) => v - (a[i] as number))
  const v = c.map((x, i) => x - (a[i] as number))
  const w = d.map((x, i) => x - (a[i] as number))
  return (
    (u[0] as number) * ((v[1] as number) * (w[2] as number) - (v[2] as number) * (w[1] as number)) -
    (u[1] as number) * ((v[0] as number) * (w[2] as number) - (v[2] as number) * (w[0] as number)) +
    (u[2] as number) * ((v[0] as number) * (w[1] as number) - (v[1] as number) * (w[0] as number))
  )
}

describe('TETRAHEDRA', () => {
  it('splits the cube into six tetrahedra around the 000-111 diagonal that fill it exactly', () => {
    expect(TETRAHEDRA).toHaveLength(6)
    for (const tet of TETRAHEDRA) {
      expect(tet[0]).toBe(0)
      expect(tet[3]).toBe(7)
    }
    const total = TETRAHEDRA.reduce((sum, tet) => sum + Math.abs(volume6(tet)), 0)
    expect(total).toBeCloseTo(6) // 6 × (1/6) × 6
    expect(new Set(TETRAHEDRA.map((t) => t.join())).size).toBe(6)
  })
})
