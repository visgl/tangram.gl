// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';
import {LayerExtension} from '@deck.gl/core';
import type {Layer, UpdateParameters} from '@deck.gl/core';
import {createSegmentAttributeUpdate, getAccessorValue, updateSharedConstants} from './line-metrics';
import {getCommonUnitScale} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

const SHADER_MODULE_NAME = 'linePattern';

const UNIFORMS = `\
layout(std140) uniform linePatternUniforms {
  vec2 textureSize;
  float pixelsPerUnit;
} linePattern;
`;

const VS = `\
${UNIFORMS}
in vec4 instanceLinePatternFrames;
in vec3 instanceLinePatternDistances;
flat out vec4 linePattern_frame;
flat out float linePattern_repeat;
out float linePattern_distance;
out float linePattern_across;
`;

const FS = `\
${UNIFORMS}
uniform sampler2D linePattern_texture;
flat in vec4 linePattern_frame;
flat in float linePattern_repeat;
in float linePattern_distance;
in float linePattern_across;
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
  vertexInputs: {instanceLinePatternFrames: 'vec4<f32>', instanceLinePatternDistances: 'vec3<f32>'},
  interStageVariables: {
    linePattern_frame: {type: 'vec4<f32>', interpolation: 'flat'},
    // The distance along the line, the position across the line, and the length of one repeat.
    linePattern_position: {type: 'vec3<f32>'}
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
  let along = select(0.0, pathPosition.y / pathLength, pathLength > 0.0);
  linePattern_frame = instanceLinePatternFrames;
  linePattern_position = vec3<f32>(
    mix(instanceLinePatternDistances.x, instanceLinePatternDistances.y, along) * linePattern.pixelsPerUnit,
    pathPosition.x * linePattern_widthRatio,
    select(0.0,
      instanceLinePatternFrames.z / instanceLinePatternFrames.w * instanceLinePatternDistances.z,
      instanceLinePatternFrames.w > 0.0)
  );
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
  if (picking.isActive <= 0.5) {
    if (linePattern_position.z <= 0.0) { discard; }
    // At a repeat boundary, interpolation can put the same pixel just below or above
    // the integer. Use the first border texel on both backends within 1e-5 repeats.
    let phase = fract(linePattern_position.x / linePattern_position.z);
    let position = vec2<f32>(select(phase, 0.0, phase > 0.99999),
      clamp(0.5 * linePattern_position.y + 0.5, 0.0, 1.0));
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
 * Adds `line-pattern` to the `PathLayer`s of a layer, as MapLibre GL JS draws it: the image is
 * stretched across the line's width and repeated along it, at its own aspect ratio. Its height is
 * the line's `line-width` at the integer zoom (`getLinePatternWidth`), and its length is measured
 * from the start of each line in the tile, in pixels at the integer zoom: between integer zooms
 * the pattern scales with the map. Each fragment takes the image's color times the stroke's own
 * color, which should be white with the line's opacity.
 *
 * `linePatternAtlas` holds the images, each with a 1 pixel border copied from its opposite edge
 * (see `getPatternAtlas`), at `linePatternMapping`'s rectangles; `getLinePattern` names a path's
 * image. `linePatternPixelsPerUnit` is 2 to the integer zoom: pixels per common unit of a Web
 * Mercator map at that zoom. In a projected view, the extension converts it to the common units of
 * the view, in which it measures the distances.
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
    return 'pathTesselator' in (layer.state || {});
  }

  initializeState(this: Layer<any>, context: unknown, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    this.getAttributeManager()?.addInstanced({
      instanceLinePatternFrames: {
        size: 4,
        accessor: 'getLinePattern',
        // deck.gl calls this with the current layer, which an arrow function would not read.
        transform(this: Layer<any>, name: string) {
          const frame = (this.props.linePatternMapping as Record<string, PatternFrame>)?.[name];
          return frame ? [frame.x, frame.y, frame.width, frame.height] : [0, 0, 0, 0];
        }
      },
      // Each segment's distances from its path's start, and the path's width at the integer zoom.
      instanceLinePatternDistances: {
        size: 3,
        accessor: ['getPath', 'getLinePatternWidth'],
        update: createSegmentAttributeUpdate(({start, end}, row) => [
          start, end, getAccessorValue(row.props.getLinePatternWidth, row)
        ]),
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
    updateSharedConstants(this, params, ['getLinePatternWidth']);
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
      return {plugins: [linePatternWGSL]};
    }
    const plugin = createShaderInjectionPlugin({
      name: SHADER_MODULE_NAME,
      vs: VS,
      fs: FS,
      inject: {
        // The distance at this vertex, from its segment's start by PathLayer's `vPathPosition.y`,
        // in the segment's widths. One repeat of the image is its width over its height, in line
        // widths at the integer zoom.
        'vs:#main-end': `
  float linePattern_along = vPathLength > 0.0 ? vPathPosition.y / vPathLength : 0.0;
  linePattern_distance = mix(
    instanceLinePatternDistances.x, instanceLinePatternDistances.y, linePattern_along
  ) * linePattern.pixelsPerUnit;
  linePattern_frame = instanceLinePatternFrames;
  linePattern_repeat = instanceLinePatternFrames.w > 0.0
    ? instanceLinePatternFrames.z / instanceLinePatternFrames.w * instanceLinePatternDistances.z
    : 0.0;
  linePattern_across = vPathPosition.x;
`,
        // As MapLibre samples it: across the image from one edge of the line to the other, and
        // along it from the border pixel before the image to the one after.
        'fs:DECKGL_FILTER_COLOR': `
  if (!bool(picking.isActive)) {
    if (linePattern_repeat <= 0.0) {
      discard;
    }
    // Use the same border texel at a repeat boundary as the WGSL shader.
    float linePattern_phase = fract(linePattern_distance / linePattern_repeat);
    vec2 linePattern_position = vec2(
      linePattern_phase > 0.99999 ? 0.0 : linePattern_phase,
      clamp(0.5 * linePattern_across + 0.5, 0.0, 1.0)
    );
    vec2 linePattern_texel = 1.0 / linePattern.textureSize;
    vec2 linePattern_uv = mix(
      linePattern_frame.xy * linePattern_texel - linePattern_texel,
      (linePattern_frame.xy + linePattern_frame.zw) * linePattern_texel + linePattern_texel,
      linePattern_position
    );
    color *= texture(linePattern_texture, linePattern_uv);
  }
`
      },
      uniformTypes: {textureSize: 'vec2<f32>', pixelsPerUnit: 'f32'}
    });
    return {plugins: [plugin]};
  }
}
