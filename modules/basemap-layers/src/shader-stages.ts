// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The shader stage that reads a uniform block, for the `bindingLayout` of a WGSL module. Without it,
// luma.gl gives the block to both stages. A WebGPU device must support only 12 uniform buffers in each
// stage. A pattern that `fill-translate` moves, on a globe with a terrain, needs 12 of them. So does a
// line with dashes or a pattern and a terrain, shadows, a mask and a filter, on a globe or with a
// `line-translate`.

/** The vertex stage. Only a browser with WebGPU has the constant `GPUShaderStage.VERTEX`. */
export const VERTEX_STAGE = 0x1;

/** The fragment stage, `GPUShaderStage.FRAGMENT`. */
export const FRAGMENT_STAGE = 0x2;
