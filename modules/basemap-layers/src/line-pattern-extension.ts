// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';
import {LayerExtension} from '@deck.gl/core';
import type {Layer, UpdateParameters} from '@deck.gl/core';
import {countOtherExtensionInputs} from './extension-state';
import {
  createSegmentAttributeUpdate,
  getAccessorValue,
  updateSharedConstants
} from './line-metrics';
import type {PathRow, SegmentDistances} from './line-metrics';
import {isPathLayer} from './line-path-style-extension';
import {lineSegmentPositionPlugin} from './line-segment-position';
import {
  DEFAULT_PATTERN_FADE_DURATION,
  defaultPatternFadeClock,
  getLayerFade,
  getViewCrossfade,
  isFadeRunning
} from './pattern-crossfade';
import {
  NO_PATTERN_FADES,
  NO_PATTERN_FRAME,
  packPatternFrame,
  patternFrameModule
} from './pattern-frame';
import type {PackedPatternFades, PatternFrame} from './pattern-frame';
import {requestFadeFrame} from './terrain-cover';
import {getCommonUnitScale} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

const SHADER_MODULE_NAME = 'linePattern';

const UNIFORMS = /* glsl */ `\
layout(std140) uniform linePatternUniforms {
  vec2 textureSize;
  vec2 fromImage;
  float pixelsPerUnit;
  float fromScale;
  float share;
} linePattern;
`;

const UNIFORM_TYPES = {
  textureSize: 'vec2<f32>',
  fromImage: 'vec2<f32>',
  pixelsPerUnit: 'f32',
  fromScale: 'f32',
  share: 'f32'
} as const;

const VS = /* glsl */ `\
${UNIFORMS}
in vec4 instanceLinePatterns;
// The image of the line, and the image that it fades from (see packPatternFrame).
flat out vec4 linePattern_images;
// The distances of the segment's ends from the start of the line, in lengths of the image.
flat out vec2 linePattern_ends;
// The position along the segment (see lineSegmentPositionPlugin), and across the line.
out vec4 linePattern_position;
`;

const FS = /* glsl */ `\
${UNIFORMS}
uniform sampler2D linePattern_texture;
flat in vec4 linePattern_images;
flat in vec2 linePattern_ends;
in vec4 linePattern_position;

/**
 * An image at a place along the line, in lengths of the image, and across it. As MapLibre samples it:
 * across the image from one edge of the line to the other, and along it from the border pixel before
 * the image to the one after.
 */
vec4 linePattern_getColor(vec4 frame, float along, float across) {
  // Use the same border texel at a repeat boundary as the WGSL shader.
  float phase = fract(along);
  vec2 position = vec2(phase > 0.99999 ? 0.0 : phase, across);
  vec2 texel = 1.0 / linePattern.textureSize;
  return texture(
    linePattern_texture,
    mix(frame.xy * texel - texel, (frame.xy + frame.zw) * texel + texel, position)
  );
}
`;

const FRAGMENT_COLOR = /* glsl */ `
  if (!bool(picking.isActive)) {
    vec4 frame = patternFrame_unpack(linePattern_images.xy);
    if (frame.w <= 0.0) {
      discard;
    }
#ifdef LINE_OFFSET_ENABLED
    float across = lineOffset_across;
#else
    float across = linePattern_position.w;
#endif
    across = clamp(0.5 * across + 0.5, 0.0, 1.0);
    float along = lineSegment_getValue(linePattern_position.xyz, linePattern_ends);
    vec4 image = linePattern_getColor(frame, along, across);
    if (linePattern.share < 1.0) {
      // The other image is as wide as the line too. Its length has the scale of its zoom.
      vec4 fromFrame = patternFrame_unpack(linePattern_images.zw);
      float ratio = frame.z * fromFrame.w / (frame.w * fromFrame.z * linePattern.fromScale);
      vec4 from = linePattern_getColor(fromFrame, along * ratio, across);
      // As MapLibre does, mix the colors with their alpha.
      float alpha = mix(from.a, image.a, linePattern.share);
      vec3 rgb = mix(from.rgb * from.a, image.rgb * image.a, linePattern.share);
      image = vec4(alpha > 0.0 ? rgb / alpha : image.rgb, alpha);
    }
    color *= image;
  }
`;

/** The attribute with the images that each path fades from. */
const FADE_ATTRIBUTE = 'instanceLinePatternFades';
/** The vertex inputs of a `PathLayer` with a pattern and with the images that each path fades from. */
const FADING_PATTERN_INPUT_COUNT = 15;

function createLinePatternGLSL(perFeatureFade: boolean): ShaderPlugin {
  return createShaderInjectionPlugin({
    name: SHADER_MODULE_NAME,
    dependencies: [patternFrameModule],
    vs: perFeatureFade ? `${VS}in vec4 ${FADE_ATTRIBUTE};\n` : VS,
    fs: FS,
    uniformTypes: UNIFORM_TYPES,
    inject: {
      'vs:#main-end': /* glsl */ `
  linePattern_position = vec4(lineSegment_position, vPathPosition.x);
  linePattern_ends = instanceLinePatterns.xy * linePattern.pixelsPerUnit;
  linePattern_images = vec4(
    instanceLinePatterns.zw,
    ${perFeatureFade ? `linePattern.fromScale > 1.0 ? ${FADE_ATTRIBUTE}.xy : ${FADE_ATTRIBUTE}.zw` : 'linePattern.fromImage'}
  );
  if (linePattern_images.w < 0.0) {
    // The line has no other image: it fades from its own one, at the other size.
    linePattern_images.zw = linePattern_images.xy;
  }
`,
      'fs:DECKGL_FILTER_COLOR': FRAGMENT_COLOR
    }
  });
}

function createLinePatternWGSL(perFeatureFade: boolean): ShaderPlugin {
  return {
    name: SHADER_MODULE_NAME,
    module: {
      name: SHADER_MODULE_NAME,
      dependencies: [patternFrameModule],
      uniformTypes: UNIFORM_TYPES,
      source: /* wgsl */ `
struct LinePatternUniforms {
  textureSize: vec2<f32>,
  fromImage: vec2<f32>,
  pixelsPerUnit: f32,
  fromScale: f32,
  share: f32,
};
@group(0) @binding(auto) var<uniform> linePattern: LinePatternUniforms;
@group(0) @binding(auto) var linePattern_texture: texture_2d<f32>;
@group(0) @binding(auto) var linePattern_textureSampler: sampler;

// An image at a place along the line, in lengths of the image, and across it.
fn linePattern_getColor(frame: vec4<f32>, along: f32, across: f32) -> vec4<f32> {
  // At a repeat boundary, interpolation can put the same pixel just below or above
  // the integer. Use the first border texel on both backends within 1e-5 repeats.
  let phase = fract(along);
  let position = vec2<f32>(select(phase, 0.0, phase > 0.99999), across);
  let texel = 1.0 / linePattern.textureSize;
  let uv = mix(frame.xy * texel - texel, (frame.xy + frame.zw) * texel + texel, position);
  return textureSampleLevel(linePattern_texture, linePattern_textureSampler, uv, 0.0);
}
`
    },
    vertexInputs: {
      instanceLinePatterns: 'vec4<f32>',
      ...(perFeatureFade ? {[FADE_ATTRIBUTE]: 'vec4<f32>' as const} : {})
    },
    interStageVariables: {
      linePattern_images: {type: 'vec4<f32>', interpolation: 'flat'},
      linePattern_ends: {type: 'vec2<f32>', interpolation: 'flat'},
      linePattern_position: {type: 'vec4<f32>'}
    },
    injections: {
      'wgsl:vs:DECKGL_FILTER_PATH_COLOR_VERTEX': /* wgsl */ `
  linePattern_position = vec4<f32>(lineSegment_position, pathPosition.x);
  linePattern_ends = instanceLinePatterns.xy * linePattern.pixelsPerUnit;
  let fromImage = ${
    perFeatureFade
      ? `select(${FADE_ATTRIBUTE}.zw, ${FADE_ATTRIBUTE}.xy, linePattern.fromScale > 1.0)`
      : 'linePattern.fromImage'
  };
  // A line without another image fades from its own one, at the other size.
  linePattern_images = vec4<f32>(
    instanceLinePatterns.zw, select(fromImage, instanceLinePatterns.zw, fromImage.y < 0.0)
  );
`,
      'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
  if (picking.isActive <= 0.5) {
    let frame = patternFrame_unpack(linePattern_images.xy);
    if (frame.w <= 0.0) { discard; }
#ifdef LINE_OFFSET_ENABLED
    let offsetAcross = lineOffset_across;
#else
    let offsetAcross = linePattern_position.w;
#endif
    let across = clamp(0.5 * offsetAcross + 0.5, 0.0, 1.0);
    let along = lineSegment_getValue(linePattern_position.xyz, linePattern_ends);
    var image = linePattern_getColor(frame, along, across);
    if (linePattern.share < 1.0) {
      // The other image is as wide as the line too. Its length has the scale of its zoom.
      let fromFrame = patternFrame_unpack(linePattern_images.zw);
      let ratio = frame.z * fromFrame.w / (frame.w * fromFrame.z * linePattern.fromScale);
      let other = linePattern_getColor(fromFrame, along * ratio, across);
      // As MapLibre does, mix the colors with their alpha.
      let alpha = mix(other.a, image.a, linePattern.share);
      let rgb = mix(other.rgb * other.a, image.rgb * image.a, linePattern.share);
      image = vec4<f32>(select(image.rgb, rgb / alpha, alpha > 0.0), alpha);
    }
    *color *= image;
  }
`
    }
  };
}

/** The plugins for a device type, for the lines with one other image and for those with their own ones. */
const LINE_PATTERN_PLUGINS = {
  webgl: [createLinePatternGLSL(false), createLinePatternGLSL(true)],
  webgpu: [createLinePatternWGSL(false), createLinePatternWGSL(true)]
};

type LinePatternModuleProps = {
  linePattern_texture: unknown;
  textureSize: [number, number];
  fromImage: [number, number];
  pixelsPerUnit: number;
  fromScale: number;
  share: number;
};

/**
 * The four values of a segment, in one vertex attribute: a line with a pattern and an offset has
 * only two left, and the application can need one. They are the distances of the segment's ends from
 * the start of its path, in units of flat common space for each pixel of the image's length, and the
 * image (see `packPatternFrame`). A path without an image does not draw.
 */
function getPatternValues({start, end, phase}: SegmentDistances, row: PathRow): number[] {
  const {linePatternMapping, getLinePattern, getLinePatternWidth} = row.props;
  const name = getAccessorValue(getLinePattern, row);
  const frame = (linePatternMapping as Record<string, PatternFrame | undefined> | null)?.[name];
  const image = packPatternFrame(frame, name, 'line-pattern');
  if (!frame || image === NO_PATTERN_FRAME) {
    return [0, 0, ...NO_PATTERN_FRAME];
  }
  // One repeat of the image is its width over its height, in line widths at the integer zoom.
  const repeat = (frame.width / frame.height) * getAccessorValue(getLinePatternWidth, row);
  return repeat > 0 ? [(phase + start) / repeat, (phase + end) / repeat, ...image] : [0, 0, ...NO_PATTERN_FRAME];
}

/** The options of `LinePatternExtension`. */
export type LinePatternExtensionOptions = {
  /**
   * Reads `getLinePatternFades` per path, from one more vertex attribute. Otherwise it must be a
   * constant, which a uniform carries. If the other extensions leave no attribute, each path fades from
   * its own image.
   */
  perFeatureFade: boolean;
};

/**
 * Adds `line-pattern` to the `PathLayer`s of a layer, as MapLibre GL JS draws it: the image is
 * stretched across the line's width, or across the gap and the two lines of a `line-gap-width`, and
 * repeated along it, at its own aspect ratio. Its height is the line's `line-width` at the integer
 * zoom (`getLinePatternWidth`), and its length is measured from the start of each line in the tile,
 * in pixels at the integer zoom: between integer zooms the pattern scales with the map. Each fragment
 * takes the image's color times the stroke's own color, which should be white with the line's
 * opacity.
 *
 * While the zoom changes, the image of the integer zoom fades in from that of the integer zoom that the
 * view came from (see `getPatternCrossfade`), which is two times or half as long. So a line with the same
 * image at both zooms fades too. `getLinePatternFades` gives the images of the zooms next to it. A line
 * without them (`NO_PATTERN_FADES`) fades from its own image.
 *
 * `linePatternAtlas` holds the images, each with a 1 pixel border copied from its opposite edge
 * (see `getPatternAtlas`), at `linePatternMapping`'s rectangles, within the first 4096 pixels of its
 * width and height; `getLinePattern` names a path's image. `linePatternZoom` is the integer zoom of the
 * image.
 */
export class LinePatternExtension extends LayerExtension<LinePatternExtensionOptions> {
  static extensionName = 'LinePatternExtension';
  static defaultProps = {
    linePatternAtlas: {type: 'image', value: null, async: true},
    linePatternMapping: {type: 'object', value: {}, async: true},
    linePatternZoom: 0,
    getLinePattern: {type: 'accessor', value: ''},
    getLinePatternWidth: {type: 'accessor', value: 1},
    getLinePatternFades: {type: 'accessor', value: NO_PATTERN_FADES},
    linePatternFadeDuration: DEFAULT_PATTERN_FADE_DURATION,
    linePatternFadeClock: {type: 'function', value: defaultPatternFadeClock}
  };

  constructor({perFeatureFade = false}: Partial<LinePatternExtensionOptions> = {}) {
    super({perFeatureFade});
  }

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
      },
      ...(extension.opts.perFeatureFade
        ? {
            [FADE_ATTRIBUTE]: {
              size: 4,
              accessor: 'getLinePatternFades',
              defaultValue: NO_PATTERN_FADES
            }
          }
        : {})
    });
  }

  updateState(this: Layer<any>, params: UpdateParameters<Layer<any>>, extension: this) {
    if (!extension.isEnabled(this)) {
      return;
    }
    if (params.props.linePatternMapping !== params.oldProps.linePatternMapping) {
      this.getAttributeManager()?.invalidate('getLinePattern');
      this.getAttributeManager()?.invalidate('getLinePatternFades');
    }
    updateSharedConstants(this, params, ['getLinePattern', 'getLinePatternWidth']);
  }

  draw(this: Layer<any>, params: any, extension: this) {
    const {linePatternAtlas: texture, linePatternZoom, getLinePatternFades: fades} = this.props;
    if (!extension.isEnabled(this) || !texture) {
      return;
    }
    const now = (this.props.linePatternFadeClock || defaultPatternFadeClock)();
    const {zoom, ...crossfade} = getViewCrossfade(
      this,
      params,
      now,
      this.props.linePatternFadeDuration
    );
    const {fromScale, share} = getLayerFade(zoom, linePatternZoom, crossfade);
    const [belowPosition, belowSize, abovePosition, aboveSize]: PackedPatternFades =
      typeof fades === 'function' ? NO_PATTERN_FADES : fades;
    const linePattern: LinePatternModuleProps = {
      linePattern_texture: texture,
      textureSize: [texture.width, texture.height],
      fromImage: fromScale > 1 ? [belowPosition, belowSize] : [abovePosition, aboveSize],
      // From common units to pixels at the integer zoom.
      pixelsPerUnit: 2 ** linePatternZoom / getCommonUnitScale(this.context.viewport),
      fromScale,
      share
    };
    this.setShaderModuleProps({[SHADER_MODULE_NAME]: linePattern});
    if (isFadeRunning(crossfade)) {
      requestFadeFrame(this, params);
    }
  }

  getShaders(this: Layer, extension: this) {
    if (!extension.isEnabled(this)) {
      return {};
    }
    const {device} = this.context;
    let {perFeatureFade} = extension.opts;
    // An extension of the application, such as a filter, can need the last attribute.
    if (
      perFeatureFade &&
      FADING_PATTERN_INPUT_COUNT + countOtherExtensionInputs(this, extension) >
        device.limits.maxVertexAttributes
    ) {
      this.getAttributeManager()!.remove([FADE_ATTRIBUTE]);
      perFeatureFade = false;
    }
    const [plugin, perFeaturePlugin] =
      LINE_PATTERN_PLUGINS[device.type === 'webgpu' ? 'webgpu' : 'webgl'];
    return {plugins: [lineSegmentPositionPlugin, perFeatureFade ? perFeaturePlugin : plugin]};
  }
}
