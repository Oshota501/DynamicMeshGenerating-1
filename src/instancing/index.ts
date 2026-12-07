/**
 * GPU instancing: many copies of one model whose motion is computed on the GPU.
 *
 * - {@link DynamicInstances} keeps an ID, a pose (position, orientation, scale), constant attributes
 *   and state for every instance in one GPU buffer, and runs an update function written in TSL once
 *   per instance on every `update()`. Updated values stay on the GPU for the next frame and for drawing.
 * - {@link DynamicInstanceBatch} draws the instances with one shared geometry and material: one
 *   instanced draw call per render pass. A `select` predicate splits the instances between batches
 *   (levels of detail, culling, species) on the GPU, and a `vertex` callback animates vertices per
 *   instance, for example trees swaying from the time and a per-tree phase.
 *
 * The module works on its own or with `DynamicMeshGenerator`: place instances on a height field with
 * `sampleHeight()`, or hand a few instances over to an SDF mesh made with `fromSdf()` while they merge.
 *
 * @packageDocumentation
 */

export { DynamicInstances } from './dynamic-instances.js'
export { DynamicInstanceBatch } from './instance-batch.js'
export type {
  DynamicInstancesOptions,
  InstanceBatchOptions,
  InstanceFieldNodes,
  InstanceFieldSpec,
  InstanceFieldSpecs,
  InstanceFieldType,
  InstanceFieldValue,
  InstanceFieldValues,
  InstanceNodes,
  InstanceSelectContext,
  InstanceUpdateContext,
  InstanceValues,
  InstanceVertexContext,
  InstanceVertexOutput,
} from './types.js'
