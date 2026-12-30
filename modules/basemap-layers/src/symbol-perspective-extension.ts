// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project32} from '@deck.gl/core';
import type {FirstPersonViewport, Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {
  fillTranslateModule,
  fillTranslateModuleWGSL,
  hasSymbolTranslate
} from './fill-style-extensions';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {getVertexInputName} from './shader-injection-plugin';
import {hasFlatAlignment} from './symbol-alignment-extension';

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
 * MapLibre GL JS's `perspectiveRatio`: the size on the screen of a symbol whose anchor is at
 * `depth`, against its own size. The perspective of the map is damped by half.
 */
export function getScreenPerspective(referenceDepth: number, depth: number): number {
  return referenceDepth > 0 && depth > 0
    ? Math.min(MAX_RATIO, 0.5 + (0.5 * referenceDepth) / depth)
    : 1;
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

const uniformTypes = {referenceDepth: 'f32', isFlat: 'f32', isConstant: 'f32'} as const;

/**
 * Multiplies the places of glyphs along a line, in pixels of the map plane (see
 * `LabelCharactersLayer`). As in MapLibre GL JS, the distances along the line change by
 * `1 / getScreenPerspective`, and the glyphs by `getPlanePerspective`. The size filter below
 * applies the second to both, so that this factor takes it out again.
 */
export const SYMBOL_LINE_SCALE = 'symbolPerspective_getLineScale()';

/**
 * The part of `SYMBOL_LINE_SCALE` that changes the distances along the line. It multiplies the places
 * of the glyphs where the size filter does not change them.
 */
export const SYMBOL_DISTANCE_SCALE = 'symbolPerspective_getDistanceScale()';

/**
 * Multiplies the width of a halo and the width over which its edges fade, two values that are
 * relative to the size of the symbol. As in MapLibre GL JS, a halo does not grow with its symbol:
 * it keeps its width in pixels of the screen, or of the map plane for a symbol drawn flat on the
 * map. There, its edges fade over a width in pixels of the screen.
 */
export const SYMBOL_HALO_SCALE = 'symbolPerspective_getHaloScale()';

/** Whether the shaders of a layer can use `SYMBOL_LINE_SCALE` and `SYMBOL_HALO_SCALE`. */
export function hasSymbolPerspective(layer: Layer): boolean {
  return layer.props.extensions.some(extension => extension instanceof SymbolPerspectiveExtension);
}

/** Takes the anchor of a symbol to where `SymbolTranslateExtension` draws it. */
const TRANSLATE_ANCHOR = 'position = fillTranslate_getPosition(position);';

/**
 * `isTranslated`: whether the layer has a `SymbolTranslateExtension` (see `hasSymbolTranslate`).
 *
 * The shader projects the anchor in one place only, at its start. `project_position` has many
 * branches, and a compiler can put a copy of it at each call: with a call at each use of the depth,
 * the text shaders took five times as long to compile on WebGPU.
 */
const getPerspectiveGLSL = (isTranslated: boolean): ShaderPlugin => ({
  name: 'symbolPerspective',
  module: {
    name: 'symbolPerspective',
    dependencies: isTranslated ? [project32, fillTranslateModule.module!] : [project32],
    vs: /* glsl */ `
layout(std140) uniform symbolPerspectiveUniforms {
  float referenceDepth;
  float isFlat;
  float isConstant;
} symbolPerspective;

// The depth of the anchor over the reference depth.
float symbolPerspective_depth;

void symbolPerspective_setDepth(vec3 anchor, vec3 anchor64Low) {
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
  if (symbolPerspective.referenceDepth <= 0.0) {
    return vec2(1.0);
  }
  float depth = symbolPerspective_depth;
  return symbolPerspective.isFlat > 0.5
    ? vec2(1.0, depth) / symbolPerspective_getFlatRatio(depth)
    : vec2(1.0 / symbolPerspective_getScreenRatio(depth));
}

float symbolPerspective_getDistanceScale() {
  float depth = symbolPerspective_depth;
  return symbolPerspective.referenceDepth > 0.0 ? 2.0 * depth / (depth + 1.0) : 1.0;
}

float symbolPerspective_getLineScale() {
  if (symbolPerspective.referenceDepth <= 0.0) {
    return 1.0;
  }
  return symbolPerspective_getDistanceScale() /
    symbolPerspective_getFlatRatio(symbolPerspective_depth);
}
`,
    uniformTypes
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      glsl: 'symbolPerspective_setDepth(instancePositions, instancePositions64Low);'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // Before a filter that takes flat symbols to the screen.
      order: -1,
      glsl: /* glsl */ `
  if (symbolPerspective.referenceDepth > 0.0 && symbolPerspective.isFlat > 0.5) {
    size.xy *= symbolPerspective_getFlatRatio(symbolPerspective_depth);
  }
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the filters that turn billboards.
      order: 1,
      glsl: /* glsl */ `
  if (symbolPerspective.referenceDepth > 0.0 && symbolPerspective.isFlat < 0.5) {
    float depth = symbolPerspective_depth;
    // deck.gl draws a billboard at project.focalDistance / w of its size.
    size.xy *= symbolPerspective_getScreenRatio(depth) * depth *
      symbolPerspective.referenceDepth / project.focalDistance;
  }
`
    }
  ]
});

/** The WGSL of `getPerspectiveGLSL`. `input`: the name of the input of the vertex shader. */
const getPerspectiveWGSL = (isTranslated: boolean, input: string): ShaderPlugin => ({
  name: 'symbolPerspective',
  module: {
    name: 'symbolPerspective',
    dependencies: isTranslated ? [fillTranslateModuleWGSL] : [],
    source: /* wgsl */ `
struct SymbolPerspectiveUniforms {
  referenceDepth: f32,
  isFlat: f32,
  isConstant: f32,
};
@group(1) @binding(auto) var<uniform> symbolPerspective: SymbolPerspectiveUniforms;

// The depth of the anchor over the reference depth.
var<private> symbolPerspective_depth: f32;

fn symbolPerspective_setDepth(anchor: vec3<f32>, anchor64Low: vec3<f32>) {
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
  if (symbolPerspective.referenceDepth <= 0.0) {
    return vec2<f32>(1.0);
  }
  let depth = symbolPerspective_depth;
  if (symbolPerspective.isFlat > 0.5) {
    return vec2<f32>(1.0, depth) / symbolPerspective_getFlatRatio(depth);
  }
  return vec2<f32>(1.0 / symbolPerspective_getScreenRatio(depth));
}

fn symbolPerspective_getDistanceScale() -> f32 {
  let depth = symbolPerspective_depth;
  return select(1.0, 2.0 * depth / (depth + 1.0), symbolPerspective.referenceDepth > 0.0);
}

fn symbolPerspective_getLineScale() -> f32 {
  if (symbolPerspective.referenceDepth <= 0.0) {
    return 1.0;
  }
  return symbolPerspective_getDistanceScale() /
    symbolPerspective_getFlatRatio(symbolPerspective_depth);
}
`,
    uniformTypes
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-start',
      wgsl: `symbolPerspective_setDepth(${input}.instancePositions, ${input}.instancePositions64Low);`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: -1,
      wgsl: /* wgsl */ `
  if (symbolPerspective.referenceDepth > 0.0 && symbolPerspective.isFlat > 0.5) {
    let flatRatio = symbolPerspective_getFlatRatio(symbolPerspective_depth);
    *size = vec3<f32>((*size).xy * flatRatio, (*size).z);
  }
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: 1,
      wgsl: /* wgsl */ `
  if (symbolPerspective.referenceDepth > 0.0 && symbolPerspective.isFlat < 0.5) {
    let depth = symbolPerspective_depth;
    // deck.gl draws a billboard at project.focalDistance / w of its size.
    let screenScale = symbolPerspective_getScreenRatio(depth) * depth *
      symbolPerspective.referenceDepth / project.focalDistance;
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
  isConstant: boolean;
};

/**
 * Changes the size of symbols sized in pixels with the depth of their anchor as MapLibre GL JS
 * does: symbols far from the camera are drawn smaller, and symbols near it larger, by half of the
 * perspective of the map. In a first-person view, only symbols that face the viewer change. The
 * halos of symbols do not change with them (see `SYMBOL_HALO_SCALE`).
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers.
 */
export class SymbolPerspectiveExtension extends LayerExtension<SymbolPerspectiveOptions> {
  static extensionName = 'SymbolPerspectiveExtension';

  constructor(opts: SymbolPerspectiveOptions = {isConstant: false}) {
    super(opts);
  }

  getShaders(this: Layer) {
    const isTranslated = hasSymbolTranslate(this);
    const plugin =
      this.context.device.type === 'webgpu'
        ? getPerspectiveWGSL(isTranslated, getVertexInputName(this))
        : getPerspectiveGLSL(isTranslated);
    return {plugins: [plugin]};
  }

  draw(this: Layer, _: unknown, extension: SymbolPerspectiveExtension) {
    const {viewport} = this.context;
    const isFlat =
      (this.props as {billboard?: boolean}).billboard === false || hasFlatAlignment(this);
    const isFirstPerson = isGeographicFirstPersonViewport(viewport);
    this.setShaderModuleProps({
      symbolPerspective: {
        referenceDepth: isFirstPerson && isFlat ? 0 : getSymbolReferenceDepth(viewport),
        isFlat: isFlat ? 1 : 0,
        isConstant: extension.opts.isConstant && !isFirstPerson ? 1 : 0
      }
    });
  }
}
