// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import type {ShaderModule} from '@luma.gl/shaders';

/**
 * One 32-bit float holds two integers below this number exactly. A pattern atlas is at most as wide
 * and as high as this (see `MAX_PATTERN_ATLAS_SIZE`).
 */
const FRAME_RADIX = 4096;

/** An image's rectangle in a pattern atlas, in pixels. */
export type PatternFrame = {x: number; y: number; width: number; height: number};

/**
 * The rectangle of an image in two numbers, as a layer with a pattern has few vertex attributes left:
 * the position (`x + 4096 * y`), and the size less one pixel (`width - 1 + 4096 * (height - 1)`).
 * Without an image, the size is below 0.
 */
export type PackedPatternFrame = readonly [position: number, size: number];

/** What a layer has in the place of an image that is missing: its height is 0. */
export const NO_PATTERN_FRAME: PackedPatternFrame = [0, -FRAME_RADIX];

/**
 * The images that a pattern fades from (see `pattern-crossfade.ts`): that of the integer zoom below, for
 * a view that zoomed in, and that of the zoom above.
 */
export type PackedPatternFades = readonly [
  belowPosition: number,
  belowSize: number,
  abovePosition: number,
  aboveSize: number
];

/** The pattern has no other images. */
export const NO_PATTERN_FADES: PackedPatternFades = [...NO_PATTERN_FRAME, ...NO_PATTERN_FRAME];

/** Packs the rectangle of the image `name` of a style property, or `NO_PATTERN_FRAME` without one. */
export function packPatternFrame(
  frame: PatternFrame | null | undefined,
  name: string,
  propertyName: string
): PackedPatternFrame {
  if (!frame) {
    return NO_PATTERN_FRAME;
  }
  const {x, y, width, height} = frame;
  if (Math.max(x, y, width - 1, height - 1) >= FRAME_RADIX) {
    log.warn(
      `[BasemapLayer] The ${propertyName} "${name}" is not in the first ${FRAME_RADIX} pixels of its ` +
        'sprite. Its features do not draw.'
    )();
    return NO_PATTERN_FRAME;
  }
  return [x + FRAME_RADIX * y, width - 1 + FRAME_RADIX * (height - 1)];
}

const UNPACK_GLSL = /* glsl */ `
/** The rectangle (x, y, width, height) of an image, from the two numbers of packPatternFrame. */
vec4 patternFrame_unpack(vec2 packedFrame) {
  vec2 high = floor(packedFrame * ${1 / FRAME_RADIX});
  vec2 low = packedFrame - high * ${FRAME_RADIX}.0;
  return vec4(low.x, high.x, low.y + 1.0, high.y + 1.0);
}
`;

/** Unpacks the result of `packPatternFrame` in a shader. */
export const patternFrameModule: ShaderModule = {
  name: 'patternFrame',
  vs: UNPACK_GLSL,
  fs: UNPACK_GLSL,
  source: /* wgsl */ `
// The rectangle (x, y, width, height) of an image, from the two numbers of packPatternFrame.
fn patternFrame_unpack(packedFrame: vec2<f32>) -> vec4<f32> {
  let high = floor(packedFrame * ${1 / FRAME_RADIX});
  let low = packedFrame - high * ${FRAME_RADIX}.0;
  return vec4<f32>(low.x, high.x, low.y + 1.0, high.y + 1.0);
}
`
};
