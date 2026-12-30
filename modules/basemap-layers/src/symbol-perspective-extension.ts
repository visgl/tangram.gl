// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project32} from '@deck.gl/core';
import type {Accessor, FirstPersonViewport, Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {
  fillTranslateModule,
  fillTranslateModuleWGSL,
  hasSymbolTranslate
} from './fill-style-extensions';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {getStyleZoom} from './projected-viewport';
import {getVertexInputName} from './shader-injection-plugin';
import {hasFlatAlignment} from './symbol-alignment-extension';
import {DATA_PAINT_UNIFORMS, type SymbolPaint} from './symbol-paint';
import type {SymbolSize, SymbolZoomScale} from './symbol-size';
import {worldCopyModule} from './world-copies';

/** The most that symbols grow with their depth, as in MapLibre GL JS's symbol shaders. */
const MAX_RATIO = 4;

/** Forward distance to the ground at the view center, limited to the far plane at the horizon. */
function getFirstPersonReferenceDepth(viewport: FirstPersonViewport): number {
  const {cameraPosition, viewMatrixInverse, projectionMatrix} = viewport;
  const groundDepth = cameraPosition[2] / viewMatrixInverse[10];
  const farDepth = projectionMatrix[14] / (projectionMatrix[10] + 1);
  const hasFarDepth = Number.isFinite(farDepth) && farDepth > 0;
  if (Number.isFinite(groundDepth) && groundDepth > 0) {
    return hasFarDepth ? Math.min(groundDepth, farDepth) : groundDepth;
  }
  return hasFarDepth ? farDepth : 0;
}

/**
 * The depth (clip-space w) at which a symbol sized in pixels has its own size: the depth of the
 * center of a map or a globe, MapLibre GL JS's `cameraToCenterDistance`, or of the ground at the
 * center of a first-person view. 0 for a viewport without a projection.
 */
export function getSymbolReferenceDepth(viewport: any): number {
  if (isGeographicFirstPersonViewport(viewport)) {
    return getFirstPersonReferenceDepth(viewport);
  }
  // As deck.gl's `project.focalDistance`, the depth at which it draws billboards at their size.
  const matrix = viewport?.projectionMatrix;
  return matrix ? matrix[15] - matrix[11] * (viewport.focalDistance ?? 1) : 0;
}

/**
 * MapLibre GL JS's `perspectiveRatio`, which changes the distances of the glyphs along a line whose
 * anchor is at `depth`. The perspective of the map is damped by half.
 */
export function getLinePerspective(referenceDepth: number, depth: number): number {
  return referenceDepth > 0 && depth > 0 ? 0.5 + (0.5 * referenceDepth) / depth : 1;
}

/**
 * The size on the screen of a symbol whose anchor is at `depth`, against its own size: at most
 * `MAX_RATIO` times `getLinePerspective`.
 */
export function getScreenPerspective(referenceDepth: number, depth: number): number {
  return Math.min(MAX_RATIO, getLinePerspective(referenceDepth, depth));
}

/**
 * The size in the map plane of a symbol drawn flat on the map, against its own size. The view then
 * draws it at about `getScreenPerspective` of its size.
 */
export function getPlanePerspective(referenceDepth: number, depth: number): number {
  return referenceDepth > 0 && depth > 0
    ? Math.min(MAX_RATIO, 0.5 + (0.5 * depth) / referenceDepth)
    : 1;
}

/**
 * The size and the paint (`SymbolPaintUniforms`) are in one block: WebGPU permits 12 uniform buffers
 * for a shader stage, and text with `text-translate` and a `MaskExtension` already uses all of them.
 */
const uniformTypes = {
  referenceDepth: 'f32',
  isFlat: 'f32',
  isConstant: 'f32',
  zoomScale: 'f32',
  zoomFactor: 'f32',
  opacity: 'f32',
  haloSize: 'vec2<f32>',
  color: 'vec4<f32>',
  haloColor: 'vec4<f32>',
  haloOpacity: 'f32'
} as const;

/**
 * Multiplies the places of glyphs along a line, in pixels of the map plane (see
 * `LabelCharactersLayer`). As in MapLibre GL JS, the distances along the line change by
 * `1 / getLinePerspective`, and the glyphs by `getPlanePerspective`. The size filter below
 * applies the second to both, so that this factor takes it out again. For text that faces the viewer,
 * the places change with the size of the glyphs. The factor also takes out the scale of the zoom: the
 * places are those at the zoom of the view.
 */
export const SYMBOL_LINE_SCALE = 'symbolPerspective_getLineScale()';

/**
 * The part of `SYMBOL_LINE_SCALE` that changes the distances along the line. It multiplies the places
 * of the glyphs where the size filter does not change them.
 */
export const SYMBOL_DISTANCE_SCALE = 'symbolPerspective_getDistanceScale()';

/**
 * Multiplies the width of a halo and the width over which its edges fade, two values that are
 * relative to the size that the symbol has in the data. As in MapLibre GL JS, a halo does not grow
 * with its symbol: it keeps its width in pixels of the screen, or of the map plane for a symbol
 * drawn flat on the map. There, its edges fade over a width in pixels of the screen.
 */
export const SYMBOL_HALO_SCALE = 'symbolPerspective_getHaloScale()';

/** Whether the shaders of a layer can use `SYMBOL_LINE_SCALE` and `SYMBOL_HALO_SCALE`. */
export function hasSymbolPerspective(layer: Layer): boolean {
  return layer.props.extensions.some(extension => extension instanceof SymbolPerspectiveExtension);
}

/**
 * The code that takes the paint of a halo at the zoom of the view (see `SymbolPaint`): the factors
 * of the width and of the blur that the halo has in the data, and its color for the color in the
 * data.
 */
export function getHaloPaintCode(layer: Layer): {
  size: string;
  getColor: (color: string) => string;
} {
  return hasSymbolPerspective(layer)
    ? {
        size: ' * symbolPerspective.haloSize',
        getColor: color => `symbolPerspective_getHaloColor(${color})`
      }
    : {size: '', getColor: color => color};
}

/**
 * Gives the icons or the glyphs of a layer their color at the zoom of the view (see `SymbolPaint`).
 * `source` is the GLSL vertex shader or the WGSL of deck.gl. `mode` is the code of the color mode of
 * an instance, by default its attribute: 0 for an image with its own colors, else 1. The color
 * filters of the other extensions come after this code, so that they change the color that is drawn.
 */
export function withSymbolPaint(layer: Layer, source: string, mode?: string): string {
  if (!hasSymbolPerspective(layer)) {
    return source;
  }
  const input = layer.context.device.type === 'webgpu' ? 'inp.' : '';
  const statement = `vColor = ${input}instanceColors;`;
  if (!source.includes(statement)) {
    throw new Error('The color in the shaders of icons and glyphs has changed');
  }
  return source.replace(
    statement,
    `vColor = symbolPerspective_getColor(${input}instanceColors, ${
      mode ?? `${input}instanceColorModes`
    });`
  );
}

/**
 * Whether a draw of a layer shows nothing, because the opacity of its symbols is 0 at the zoom of
 * the view. A picking pass draws them.
 */
export function isSymbolDrawHidden(
  layer: Layer<SymbolPerspectiveExtensionProps>,
  params: any
): boolean {
  const {symbolPaint} = layer.props;
  return (
    symbolPaint?.getUniforms(getStyleZoom(layer.context.viewport)).opacity === 0 &&
    !params?.shaderModuleProps?.picking?.isActive
  );
}

/** Takes the anchor of a symbol to where `SymbolTranslateExtension` draws it. */
const TRANSLATE_ANCHOR = 'position = fillTranslate_getPosition(position);';

/** The attribute of `getSizeRange`. Glyphs have the values in `GLYPH_ATTRIBUTE`. */
const SIZE_RANGE_ATTRIBUTE = 'instanceSizeRanges';
const SIZE_RANGE_INPUT = {[SIZE_RANGE_ATTRIBUTE]: 'vec2<f32>'} as const;
/** The attribute of `LabelCharactersLayer` whose last two values are those of `getSizeRange`. */
const GLYPH_ATTRIBUTE = 'instanceGlyphCenters';

function hasGlyphAttribute(layer: Layer): boolean {
  return Boolean(layer.getAttributeManager()?.attributes[GLYPH_ATTRIBUTE]);
}

/**
 * `isTranslated`: whether the layer has a `SymbolTranslateExtension` (see `hasSymbolTranslate`).
 * `isGlyphLayer`: whether the layer has the size ranges in `GLYPH_ATTRIBUTE`.
 *
 * The shader projects the anchor in one place only, at its start. `project_position` has many
 * branches, and a compiler can put a copy of it at each call: with a call at each use of the depth,
 * the text shaders took five times as long to compile on WebGPU.
 */
const getPerspectiveGLSL = (isTranslated: boolean, isGlyphLayer: boolean): ShaderPlugin => ({
  name: 'symbolPerspective',
  vertexInputs: isGlyphLayer ? {} : SIZE_RANGE_INPUT,
  module: {
    name: 'symbolPerspective',
    dependencies: isTranslated
      ? [project32, worldCopyModule, fillTranslateModule.module!]
      : [project32, worldCopyModule],
    vs: /* glsl */ `
layout(std140) uniform symbolPerspectiveUniforms {
  float referenceDepth;
  float isFlat;
  float isConstant;
  float zoomScale;
  float zoomFactor;
  float opacity;
  vec2 haloSize;
  vec4 color;
  vec4 haloColor;
  float haloOpacity;
} symbolPerspective;

// The depth of the anchor over the reference depth, or 1 where the depth is not used.
float symbolPerspective_depth;
// The size of the symbol at the zoom of the view over the size in the data.
float symbolPerspective_zoomScale;

void symbolPerspective_setZoomScale(vec2 sizeRange) {
  symbolPerspective_zoomScale = symbolPerspective.zoomScale *
    mix(sizeRange.x, sizeRange.y, symbolPerspective.zoomFactor);
}

void symbolPerspective_setDepth(vec3 anchor, vec3 anchor64Low) {
  symbolPerspective_depth = 1.0;
  if (symbolPerspective.referenceDepth <= 0.0) {
    return;
  }
  vec4 position = vec4(project_position(anchor, anchor64Low), 1.0);
  ${isTranslated ? TRANSLATE_ANCHOR : ''}
  symbolPerspective_depth =
    max(0.0, project_common_position_to_clipspace(position).w) / symbolPerspective.referenceDepth;
}

float symbolPerspective_getFlatRatio(float depth) {
  return symbolPerspective.isConstant > 0.5 ? 1.0 : min(${MAX_RATIO.toFixed(1)}, 0.5 + 0.5 * depth);
}

float symbolPerspective_getScreenRatio(float depth) {
  return symbolPerspective.isConstant > 0.5 || depth <= 0.0
    ? 1.0
    : min(${MAX_RATIO.toFixed(1)}, 0.5 + 0.5 / depth);
}

vec2 symbolPerspective_getHaloScale() {
  float scale = 1.0 / max(symbolPerspective_zoomScale, 1e-6);
  if (symbolPerspective.referenceDepth <= 0.0) {
    return vec2(scale);
  }
  float depth = symbolPerspective_depth;
  return symbolPerspective.isFlat > 0.5
    ? scale * vec2(1.0, depth) / symbolPerspective_getFlatRatio(depth)
    : vec2(scale / symbolPerspective_getScreenRatio(depth));
}

float symbolPerspective_getDistanceScale() {
  float depth = symbolPerspective_depth;
  return symbolPerspective.referenceDepth > 0.0 ? 2.0 * depth / (depth + 1.0) : 1.0;
}

float symbolPerspective_getLineScale() {
  float scale = 1.0 / max(symbolPerspective_zoomScale, 1e-6);
  if (symbolPerspective.referenceDepth <= 0.0 || symbolPerspective.isFlat < 0.5) {
    return scale;
  }
  return scale * symbolPerspective_getDistanceScale() /
    symbolPerspective_getFlatRatio(symbolPerspective_depth);
}

// The color of the data, or the color of the paint with the alpha of both.
vec4 symbolPerspective_applyColor(vec4 color, vec4 paint) {
  return paint.a < 0.0 ? color : vec4(paint.rgb, color.a * paint.a);
}

// An image with its own colors (a mode of 0) takes the opacity only.
vec4 symbolPerspective_getColor(vec4 color, float mode) {
  vec4 result = mode < 0.5 ? color : symbolPerspective_applyColor(color, symbolPerspective.color);
  return vec4(result.rgb, result.a * symbolPerspective.opacity);
}

vec4 symbolPerspective_getHaloColor(vec4 color) {
  vec4 result = symbolPerspective_applyColor(color, symbolPerspective.haloColor);
  return vec4(result.rgb, result.a * symbolPerspective.haloOpacity);
}
`,
    uniformTypes
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      glsl: /* glsl */ `
  symbolPerspective_setDepth(worldCopy_getPosition(instancePositions), instancePositions64Low);
  symbolPerspective_setZoomScale(${isGlyphLayer ? `${GLYPH_ATTRIBUTE}.yz` : SIZE_RANGE_ATTRIBUTE});
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // Before a filter that takes flat symbols to the screen.
      order: -1,
      glsl: /* glsl */ `
  if (symbolPerspective.isFlat > 0.5) {
    size.xy *= symbolPerspective_zoomScale;
    if (symbolPerspective.referenceDepth > 0.0) {
      size.xy *= symbolPerspective_getFlatRatio(symbolPerspective_depth);
    }
  }
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the filters that turn billboards.
      order: 1,
      glsl: /* glsl */ `
  if (symbolPerspective.isFlat < 0.5) {
    size.xy *= symbolPerspective_zoomScale;
    if (symbolPerspective.referenceDepth > 0.0) {
      float depth = symbolPerspective_depth;
      // deck.gl draws a billboard at project.focalDistance / w of its size.
      size.xy *= symbolPerspective_getScreenRatio(depth) * depth *
        symbolPerspective.referenceDepth / project.focalDistance;
    }
  }
`
    }
  ]
});

/** The WGSL of `getPerspectiveGLSL`. `input`: the name of the input of the vertex shader. */
const getPerspectiveWGSL = (
  isTranslated: boolean,
  isGlyphLayer: boolean,
  input: string
): ShaderPlugin => ({
  name: 'symbolPerspective',
  vertexInputs: isGlyphLayer ? {} : SIZE_RANGE_INPUT,
  module: {
    name: 'symbolPerspective',
    dependencies: isTranslated ? [worldCopyModule, fillTranslateModuleWGSL] : [worldCopyModule],
    source: /* wgsl */ `
struct SymbolPerspectiveUniforms {
  referenceDepth: f32,
  isFlat: f32,
  isConstant: f32,
  zoomScale: f32,
  zoomFactor: f32,
  opacity: f32,
  haloSize: vec2<f32>,
  color: vec4<f32>,
  haloColor: vec4<f32>,
  haloOpacity: f32,
};
@group(1) @binding(auto) var<uniform> symbolPerspective: SymbolPerspectiveUniforms;

// The depth of the anchor over the reference depth, or 1 where the depth is not used.
var<private> symbolPerspective_depth: f32;
// The size of the symbol at the zoom of the view over the size in the data.
var<private> symbolPerspective_zoomScale: f32;

fn symbolPerspective_setZoomScale(sizeRange: vec2<f32>) {
  symbolPerspective_zoomScale = symbolPerspective.zoomScale *
    mix(sizeRange.x, sizeRange.y, symbolPerspective.zoomFactor);
}

fn symbolPerspective_setDepth(anchor: vec3<f32>, anchor64Low: vec3<f32>) {
  symbolPerspective_depth = 1.0;
  if (symbolPerspective.referenceDepth <= 0.0) {
    return;
  }
  var position = vec4<f32>(project_position_vec3_f64(anchor, anchor64Low), 1.0);
  ${isTranslated ? TRANSLATE_ANCHOR : ''}
  symbolPerspective_depth =
    max(0.0, project_common_position_to_clipspace(position).w) / symbolPerspective.referenceDepth;
}

fn symbolPerspective_getFlatRatio(depth: f32) -> f32 {
  return select(min(${MAX_RATIO.toFixed(1)}, 0.5 + 0.5 * depth), 1.0, symbolPerspective.isConstant > 0.5);
}

fn symbolPerspective_getScreenRatio(depth: f32) -> f32 {
  if (symbolPerspective.isConstant > 0.5 || depth <= 0.0) {
    return 1.0;
  }
  return min(${MAX_RATIO.toFixed(1)}, 0.5 + 0.5 / depth);
}

fn symbolPerspective_getHaloScale() -> vec2<f32> {
  let scale = 1.0 / max(symbolPerspective_zoomScale, 1e-6);
  if (symbolPerspective.referenceDepth <= 0.0) {
    return vec2<f32>(scale);
  }
  let depth = symbolPerspective_depth;
  if (symbolPerspective.isFlat > 0.5) {
    return scale * vec2<f32>(1.0, depth) / symbolPerspective_getFlatRatio(depth);
  }
  return vec2<f32>(scale / symbolPerspective_getScreenRatio(depth));
}

fn symbolPerspective_getDistanceScale() -> f32 {
  let depth = symbolPerspective_depth;
  return select(1.0, 2.0 * depth / (depth + 1.0), symbolPerspective.referenceDepth > 0.0);
}

fn symbolPerspective_getLineScale() -> f32 {
  let scale = 1.0 / max(symbolPerspective_zoomScale, 1e-6);
  if (symbolPerspective.referenceDepth <= 0.0 || symbolPerspective.isFlat < 0.5) {
    return scale;
  }
  return scale * symbolPerspective_getDistanceScale() /
    symbolPerspective_getFlatRatio(symbolPerspective_depth);
}

// The color of the data, or the color of the paint with the alpha of both.
fn symbolPerspective_applyColor(color: vec4<f32>, paint: vec4<f32>) -> vec4<f32> {
  return select(vec4<f32>(paint.rgb, color.a * paint.a), color, paint.a < 0.0);
}

// An image with its own colors (a mode of 0) takes the opacity only.
fn symbolPerspective_getColor(color: vec4<f32>, mode: f32) -> vec4<f32> {
  let painted = symbolPerspective_applyColor(color, symbolPerspective.color);
  let result = select(painted, color, mode < 0.5);
  return vec4<f32>(result.rgb, result.a * symbolPerspective.opacity);
}

fn symbolPerspective_getHaloColor(color: vec4<f32>) -> vec4<f32> {
  let result = symbolPerspective_applyColor(color, symbolPerspective.haloColor);
  return vec4<f32>(result.rgb, result.a * symbolPerspective.haloOpacity);
}
`,
    uniformTypes
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      wgsl: /* wgsl */ `
  symbolPerspective_setDepth(worldCopy_getPosition(${input}.instancePositions), ${input}.instancePositions64Low);
  symbolPerspective_setZoomScale(${
    isGlyphLayer ? `${input}.${GLYPH_ATTRIBUTE}.yz` : SIZE_RANGE_ATTRIBUTE
  });
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: -1,
      wgsl: /* wgsl */ `
  if (symbolPerspective.isFlat > 0.5) {
    var flatScale = symbolPerspective_zoomScale;
    if (symbolPerspective.referenceDepth > 0.0) {
      flatScale *= symbolPerspective_getFlatRatio(symbolPerspective_depth);
    }
    *size = vec3<f32>((*size).xy * flatScale, (*size).z);
  }
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: 1,
      wgsl: /* wgsl */ `
  if (symbolPerspective.isFlat < 0.5) {
    var screenScale = symbolPerspective_zoomScale;
    if (symbolPerspective.referenceDepth > 0.0) {
      let depth = symbolPerspective_depth;
      // deck.gl draws a billboard at project.focalDistance / w of its size.
      screenScale *= symbolPerspective_getScreenRatio(depth) * depth *
        symbolPerspective.referenceDepth / project.focalDistance;
    }
    *size = vec3<f32>((*size).xy * screenScale, (*size).z);
  }
`
    }
  ]
});

type SymbolPerspectiveOptions = {
  /**
   * Whether symbols keep their size on the screen (or in the map plane) at every depth. MapLibre
   * GL JS draws the text and the icons of a style layer with an `icon-offset` so.
   */
  isConstant?: boolean;
  /** Whether the depth changes the size at all, as it does for symbols sized in pixels. Default true. */
  isDepthUsed?: boolean;
};

/** Props that {@link SymbolPerspectiveExtension} adds to a layer of symbols. */
export type SymbolPerspectiveExtensionProps<DataT = unknown> = {
  /** The style property that gives the size, or null for symbols that have the size in the data. */
  symbolSize?: SymbolSize | null;
  /** `SymbolSize.getRange` of each symbol. Default `[1, 1]`. */
  getSizeRange?: Accessor<DataT, [number, number]>;
  /** The paint that depends on the zoom only, or null for symbols that have all paint in the data. */
  symbolPaint?: SymbolPaint | null;
};

const NO_ZOOM_SCALE: SymbolZoomScale = {scale: 1, factor: 0};

/**
 * Draws symbols at their size and in their paint at the zoom of the view, which `symbolSize` and
 * `symbolPaint` give, without an update of the data. It also changes the size of symbols sized in
 * pixels with the depth of their anchor as MapLibre GL JS does: symbols far from the camera are
 * drawn smaller, and symbols near it larger, by half of the perspective of the map. In a
 * first-person view, only symbols that face the viewer change. The halos of symbols do not change
 * with them (see `SYMBOL_HALO_SCALE`).
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers. Only `LabelTextLayer` and `LabelIconLayer` draw the paint (see `withSymbolPaint`).
 */
export class SymbolPerspectiveExtension extends LayerExtension<SymbolPerspectiveOptions> {
  static extensionName = 'SymbolPerspectiveExtension';
  static defaultProps = {
    symbolSize: {type: 'object', value: null, compare: false},
    getSizeRange: {type: 'accessor', value: [1, 1]},
    symbolPaint: {type: 'object', value: null, compare: false}
  };

  constructor(opts: SymbolPerspectiveOptions = {}) {
    super(opts);
  }

  getShaders(this: Layer) {
    const isTranslated = hasSymbolTranslate(this);
    const isGlyphLayer = hasGlyphAttribute(this);
    const plugin =
      this.context.device.type === 'webgpu'
        ? getPerspectiveWGSL(isTranslated, isGlyphLayer, getVertexInputName(this))
        : getPerspectiveGLSL(isTranslated, isGlyphLayer);
    return {plugins: [plugin]};
  }

  initializeState(this: Layer) {
    if (!hasGlyphAttribute(this)) {
      this.getAttributeManager()?.addInstanced({
        [SIZE_RANGE_ATTRIBUTE]: {size: 2, accessor: 'getSizeRange', defaultValue: [1, 1]}
      });
    }
  }

  draw(
    this: Layer<SymbolPerspectiveExtensionProps>,
    _: unknown,
    extension: SymbolPerspectiveExtension
  ) {
    const {viewport} = this.context;
    const {isConstant = false, isDepthUsed = true} = extension.opts;
    const isFlat =
      (this.props as {billboard?: boolean}).billboard === false || hasFlatAlignment(this);
    const isFirstPerson = isGeographicFirstPersonViewport(viewport);
    const hasDepth = isDepthUsed && !(isFirstPerson && isFlat);
    const {symbolSize, symbolPaint} = this.props;
    const zoom = getStyleZoom(viewport);
    const {scale, factor} = symbolSize?.getZoomScale(zoom) ?? NO_ZOOM_SCALE;
    this.setShaderModuleProps({
      symbolPerspective: {
        referenceDepth: hasDepth ? getSymbolReferenceDepth(viewport) : 0,
        isFlat: isFlat ? 1 : 0,
        isConstant: isConstant && !isFirstPerson ? 1 : 0,
        zoomScale: scale,
        zoomFactor: factor,
        ...(symbolPaint?.getUniforms(zoom) ?? DATA_PAINT_UNIFORMS)
      }
    });
  }
}
