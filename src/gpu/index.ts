/**
 * Internal GPU code generators shared by the mesh builders. Not part of the public package API.
 *
 * @packageDocumentation
 */

export { checkLimits, requireWebGPU, WORKGROUP_SIZE, type DeviceLimits } from './device.js'
export { GpuHeightProfile, heightStructureKey } from './height.js'
export { GpuSdfField } from './sdf.js'
export { type TslNode, uniqueName } from './tsl.js'
