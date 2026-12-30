// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';
import {LayerExtension, log} from '@deck.gl/core';
import type {Layer, UpdateParameters} from '@deck.gl/core';
import {
  createSegmentAttributeUpdate,
  getAccessorValue,
  updateSharedConstants
} from './line-metrics';
import type {PathRow, SegmentDistances} from './line-metrics';
import {isPathLayer} from './line-path-style-extension';
import {lineSegmentPositionPlugin} from './line-segment-position';
import {getCommonUnitScale} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

const SHADER_MODULE_NAME = 'linePattern';

/**
 * One 32-bit float holds two integers below this number exactly. A pattern atlas is at most as wide
 * and as high as this (see `MAX_PATTERN_ATLAS_SIZE`).
 */
const FRAME_RADIX = 4096;
/** The attribute of a line without an image: its height is 0. */
const NO_IMAGE = [0, 0, 0, -FRAME_RADIX];

const UNIFORMS = `\
layout(std140) uniform linePatternUniforms {
  vec2 textureSize;
  float pixelsPerUnit;
} linePattern;
`;

const VS = `\
${UNIFORMS}
in vec4 instanceLinePatterns;
flat out vec4 linePattern_frame;
// The distances of the segment's ends from the start of the line, in lengths of the image.
flat out vec2 linePattern_ends;
// The position along the segment (see lineSegmentPositionPlugin), and across the line.
out vec4 linePattern_position;
`;

const FS = `\
${UNIFORMS}
uniform sampler2D linePattern_texture;
flat in vec4 linePattern_frame;
flat in vec2 linePattern_ends;
in vec4 linePattern_position;
`;

const linePatternWGSL: ShaderPlugin = {
  name: SHADER_MODULE_NAME,
  module: {
    name: SHADER_MODULE_NAME,
    uniformTypes: {textureSize: 'vec2<f32>', pixelsPerUnit: 'f32'},
    source: /* wgsl */ `
struct LinePatternUniforms {
  textureSize: vec2<f32>,
  pixelsPerUnit: f32,
};
@group(0) @binding(auto) var<uniform> linePattern: LinePatternUniforms;
@group(0) @binding(auto) var linePattern_texture: texture_2d<f32>;
@group(0) @binding(auto) var linePattern_textureSampler: sampler;
`
  },
  vertexInputs: {instanceLinePatterns: 'vec4<f32>'},
  interStageVariables: {
    linePattern_frame: {type: 'vec4<f32>', interpolation: 'flat'},
    linePattern_ends: {type: 'vec2<f32>', interpolation: 'flat'},
    linePattern_position: {type: 'vec4<f32>'}
  },
  injections: {
    'wgsl:vs:#decl': 'var<private> linePattern_widthRatio: f32 = 1.0;',
    // LineBlurExtension includes half a device pixel at each edge on WebGL.
    // Use the same image extent without changing the WebGPU stroke geometry.
    'wgsl:vs:DECKGL_FILTER_SIZE': /* wgsl */ `
#ifndef PATH_STYLE_OFFSET
  let halfWidth = (*size).x;
  if (halfWidth > 0.0) {
    linePattern_widthRatio = halfWidth / (halfWidth + 0.5 / project.devicePixelRatio);
  }
#endif
`,
    'wgsl:vs:DECKGL_FILTER_PATH_COLOR_VERTEX': /* wgsl */ `
  linePattern_position = vec4<f32>(lineSegment_position, pathPosition.x * linePattern_widthRatio);
  linePattern_ends = instanceLinePatterns.xy * linePattern.pixelsPerUnit;
  {
    let high = floor(instanceLinePatterns.zw * ${1 / FRAME_RADIX});
    let low = instanceLinePatterns.zw - high * ${FRAME_RADIX}.0;
    linePattern_frame = vec4<f32>(low.x, high.x, low.y + 1.0, high.y + 1.0);
  }
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
  if (picking.isActive <= 0.5) {
    if (linePattern_frame.w <= 0.0) { discard; }
    // At a repeat boundary, interpolation can put the same pixel just below or above
    // the integer. Use the first border texel on both backends within 1e-5 repeats.
    let phase = fract(lineSegment_getValue(linePattern_position.xyz, linePattern_ends));
#ifdef LINE_OFFSET_ENABLED
    let across = lineOffset_across;
#else
    let across = linePattern_position.w;
#endif
    let position = vec2<f32>(select(phase, 0.0, phase > 0.99999), clamp(0.5 * across + 0.5, 0.0, 1.0));
    let texel = 1.0 / linePattern.textureSize;
    let uv = mix(linePattern_frame.xy * texel - texel,
      (linePattern_frame.xy + linePattern_frame.zw) * texel + texel, position);
    *color *= textureSampleLevel(linePattern_texture, linePattern_textureSampler, uv, 0.0);
  }
`
  }
};

type LinePatternModuleProps = {
  linePattern_texture: unknown;
  textureSize: [number, number];
  pixelsPerUnit: number;
};

/** An image's rectangle in the pattern atlas, in pixels. */
type PatternFrame = {x: number; y: number; width: number; height: number};

/**
 * The four values of a segment, in one vertex attribute: a line with a pattern and an offset has
 * only two left, and the application can need one. They are the distances of the segment's ends from
 * the start of its path, in units of flat common space for each pixel of the image's length, the
 * position of the image in the atlas (`x + 4096 * y`), and its size less one pixel
 * (`width - 1 + 4096 * (height - 1)`). A path without an image does not draw.
 */
function getPatternValues({start, end, phase}: SegmentDistances, row: PathRow): number[] {
  const {linePatternMapping, getLinePattern, getLinePatternWidth} = row.props;
  const name = getAccessorValue(getLinePattern, row);
  const frame = (linePatternMapping as Record<string, PatternFrame> | null)?.[name];
  if (!frame) {
    return NO_IMAGE;
  }
  const {x, y, width, height} = frame;
  if (Math.max(x, y, width - 1, height - 1) >= FRAME_RADIX) {
    log.warn(
      `[BasemapLayer] The line-pattern "${name}" is not in the first ${FRAME_RADIX} pixels of its ` +
        'sprite. Its lines do not draw.'
    )();
    return NO_IMAGE;
  }
  // One repeat of the image is its width over its height, in line widths at the integer zoom.
  const repeat = (width / height) * getAccessorValue(getLinePatternWidth, row);
  return repeat > 0
    ? [
        (phase + start) / repeat,
        (phase + end) / repeat,
        x + FRAME_RADIX * y,
        width - 1 + FRAME_RADIX * (height - 1)
      ]
    : NO_IMAGE;
}

/**
 * Adds `line-pattern` to the `PathLayer`s of a layer, as MapLibre GL JS draws it: the image is
 * stretched across the line's width, or across the gap and the two lines of a `line-gap-width`, and
 * repeated along it, at its own aspect ratio. Its height is the line's `line-width` at the integer
 * zoom (`getLinePatternWidth`), and its length is measured from the start of each line in the tile,
 * in pixels at the integer zoom: between integer zooms the pattern scales with the map. Each fragment
 * takes the image's color times the stroke's own color, which should be white with the line's
 * opacity.
 *
 * `linePatternAtlas` holds the images, each with a 1 pixel border copied from its opposite edge
 * (see `getPatternAtlas`), at `linePatternMapping`'s rectangles, within the first 4096 pixels of its
 * width and height; `getLinePattern` names a path's image. `linePatternPixelsPerUnit` is 2 to the
 * integer zoom: pixels per common unit of a Web Mercator map at that zoom. In a projected view, the
 * extension converts it to the common units of the view, in which it measures the distances.
 */
export class LinePatternExtension extends LayerExtension {
  static extensionName = 'LinePatternExtension';
  static defaultProps = {
    linePatternAtlas: {type: 'image', value: null, async: true},
    linePatternMapping: {type: 'object', value: {}, async: true},
    linePatternPixelsPerUnit: 1,
    getLinePattern: {type: 'accessor', value: ''},
    getLinePatternWidth: {type: 'accessor', value: 1}
  };

  isEnabled(layer: Layer): boolean {
    return isPathLayer(layer);
  }

  initializeState(this: Layer<any>, context: unknown, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    this.getAttributeManager()?.addInstanced({
      instanceLinePatterns: {
        size: 4,
        accessor: ['getPath', 'getLinePattern', 'getLinePatternWidth'],
        update: createSegmentAttributeUpdate(getPatternValues),
        noAlloc: false
      }
    });
  }

  updateState(this: Layer<any>, params: UpdateParameters<Layer<any>>, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    if (params.props.linePatternMapping !== params.oldProps.linePatternMapping) {
      this.getAttributeManager()?.invalidate('getLinePattern');
    }
    updateSharedConstants(this, params, ['getLinePattern', 'getLinePatternWidth']);
  }

  draw(this: Layer<any>, params: unknown, extension: this) {
    const texture = this.props.linePatternAtlas;
    if (!extension.isEnabled(this) || !texture) {
      return;
    }
    const linePattern: LinePatternModuleProps = {
      linePattern_texture: texture,
      textureSize: [texture.width, texture.height],
      pixelsPerUnit:
        (Number(this.props.linePatternPixelsPerUnit) || 1) / getCommonUnitScale(this.context.viewport)
    };
    this.setShaderModuleProps({[SHADER_MODULE_NAME]: linePattern});
  }

  getShaders(this: Layer, extension: this) {
    if (!extension.isEnabled(this)) {
      return {};
    }
    if (this.context.device.type === 'webgpu') {
      return {plugins: [lineSegmentPositionPlugin, linePatternWGSL]};
    }
    const plugin = createShaderInjectionPlugin({
      name: SHADER_MODULE_NAME,
      vs: VS,
      fs: FS,
      inject: {
        'vs:#main-end': `
  linePattern_position = vec4(lineSegment_position, vPathPosition.x);
  linePattern_ends = instanceLinePatterns.xy * linePattern.pixelsPerUnit;
  {
    vec2 high = floor(instanceLinePatterns.zw * ${1 / FRAME_RADIX});
    vec2 low = instanceLinePatterns.zw - high * ${FRAME_RADIX}.0;
    linePattern_frame = vec4(low.x, high.x, low.y + 1.0, high.y + 1.0);
  }
`,
        // As MapLibre samples it: across the image from one edge of the line to the other, and
        // along it from the border pixel before the image to the one after.
        'fs:DECKGL_FILTER_COLOR': `
  if (!bool(picking.isActive)) {
    if (linePattern_frame.w <= 0.0) {
      discard;
    }
    // Use the same border texel at a repeat boundary as the WGSL shader.
    float phase = fract(lineSegment_getValue(linePattern_position.xyz, linePattern_ends));
#ifdef LINE_OFFSET_ENABLED
    float across = lineOffset_across;
#else
    float across = linePattern_position.w;
#endif
    vec2 position = vec2(phase > 0.99999 ? 0.0 : phase, clamp(0.5 * across + 0.5, 0.0, 1.0));
    vec2 texel = 1.0 / linePattern.textureSize;
    vec2 linePattern_uv = mix(
      linePattern_frame.xy * texel - texel,
      (linePattern_frame.xy + linePattern_frame.zw) * texel + texel,
      position
    );
    color *= texture(linePattern_texture, linePattern_uv);
  }
`
      },
      uniformTypes: {textureSize: 'vec2<f32>', pixelsPerUnit: 'f32'}
    });
    return {plugins: [lineSegmentPositionPlugin, plugin]};
  }
}
