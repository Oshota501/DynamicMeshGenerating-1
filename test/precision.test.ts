/**
 * Unit tests for the float32 grid precision check.
 */
import { describe, expect, it } from 'vitest'
import { checkGridPrecision } from '../src/sdf-mesh/sdf-driver.js'

describe('checkGridPrecision', () => {
  it('accepts ordinary grids', () => {
    expect(() => checkGridPrecision({ min: [-2, -1, -1], max: [2, 1, 1] }, [64, 32, 32])).not.toThrow()
  })

  it('rejects grids whose neighbouring points collapse in float32', () => {
    expect(() => checkGridPrecision({ min: [1e7, 0, 0], max: [1e7 + 1, 1, 1] }, [64, 4, 4])).toThrow(RangeError)
  })
})
