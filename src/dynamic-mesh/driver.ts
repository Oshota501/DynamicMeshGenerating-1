/**
 * Internal strategy interface implemented by the height grid and SDF mesh drivers.
 *
 * @packageDocumentation
 */

import type { SdfNode } from '../field/types.js'
import type { HeightProfile } from '../height-field/types.js'

/** The GPU work behind one {@link DynamicMeshGenerator}. */
export interface MeshDriver {
  /**
   * Queues a validated height profile for the next tick.
   *
   * @param profile - Validated profile.
   * @throws Error when the driver does not use height profiles.
   */
  setProfile(profile: HeightProfile): void
  /**
   * Queues a validated SDF for the next tick.
   *
   * @param field - Validated tree.
   * @throws Error when the driver does not use SDFs.
   */
  setField(field: SdfNode): void
  /**
   * Applies queued changes and dispatches one compute pass.
   *
   * @param timeSeconds - Finite time in seconds.
   */
  tick(timeSeconds: number): void
  /** Frees GPU resources owned by the driver. */
  dispose(): void
}
