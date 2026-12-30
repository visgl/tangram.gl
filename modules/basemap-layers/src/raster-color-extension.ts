// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT AND BSD-3-Clause
// Copyright (c) vis.gl contributors
// Copyright (c) 2023, MapLibre contributors
// Copyright (c) 2020, Mapbox

/**
 * @license
 * Portions of this file are adapted from MapLibre GL JS v6.13.0,
 * src/shaders/glsl/raster.fragment.glsl,
 * under these licenses (see also THIRD-PARTY-NOTICES.md):
 *
 * Copyright (c) 2023, MapLibre contributors
 *
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 *     * Redistributions of source code must retain the above copyright notice,
 *       this list of conditions and the following disclaimer.
 *     * Redistributions in binary form must reproduce the above copyright notice,
 *       this list of conditions and the following disclaimer in the documentation
 *       and/or other materials provided with the distribution.
 *     * Neither the name of MapLibre GL JS nor the names of its contributors
 *       may be used to endorse or promote products derived from this software
 *       without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 * PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 * LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 * NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 *
 * MapLibre GL JS contains code from mapbox-gl-js v1.13 and earlier, licensed under a
 * BSD-3-Clause license:
 *
 * Copyright (c) 2020, Mapbox
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 * * Redistributions of source code must retain the above copyright notice,
 *   this list of conditions and the following disclaimer.
 * * Redistributions in binary form must reproduce the above copyright notice,
 *   this list of conditions and the following disclaimer in the documentation
 *   and/or other materials provided with the distribution.
 * * Neither the name of Mapbox GL JS nor the names of its contributors
 *   may be used to endorse or promote products derived from this software
 *   without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 * PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 * LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 * NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE,
 * EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import {LayerExtension} from '@deck.gl/core';
import type {CompositeLayer, Layer} from '@deck.gl/core';
import {getLayerPaintZoom} from './zoom-paint-extension';

/** The style values of a raster layer's color adjustments, as evaluated from its paint. */
export type RasterColorAdjustments = {
  /** `raster-brightness-min`, 0 to 1. */
  brightnessMin: number;
  /** `raster-brightness-max`, 0 to 1. */
  brightnessMax: number;
  /** `raster-saturation`, -1 to 1. */
  saturation: number;
  /** `raster-contrast`, -1 to 1. */
  contrast: number;
  /** `raster-hue-rotate`, in degrees. */
  hueRotate: number;
};

/** The style specification's defaults, which leave colors unchanged. */
export const DEFAULT_RASTER_COLOR_ADJUSTMENTS: RasterColorAdjustments = {
  brightnessMin: 0,
  brightnessMax: 1,
  saturation: 0,
  contrast: 0,
  hueRotate: 0
};

/** The shader uniforms of a set of color adjustments, computed as MapLibre GL JS does. */
export type RasterColorUniforms = {
  brightnessLow: number;
  brightnessHigh: number;
  saturationFactor: number;
  contrastFactor: number;
  spinWeights: [number, number, number];
};

/** Weights that rotate an RGB color about the gray axis by `angle` degrees. */
function getSpinWeights(angle: number): [number, number, number] {
  const radians = (angle * Math.PI) / 180;
  const s = Math.sin(radians);
  const c = Math.cos(radians);
  return [(2 * c + 1) / 3, (-Math.sqrt(3) * s - c + 1) / 3, (Math.sqrt(3) * s - c + 1) / 3];
}

function getContrastFactor(contrast: number): number {
  return contrast > 0 ? 1 / (1 - contrast) : 1 + contrast;
}

function getSaturationFactor(saturation: number): number {
  return saturation > 0 ? 1 - 1 / (1.001 - saturation) : -saturation;
}

/** Converts color adjustments to shader uniforms, with MapLibre GL JS's `raster` program math. */
export function getRasterColorUniforms(adjustments: RasterColorAdjustments): RasterColorUniforms {
  return {
    brightnessLow: adjustments.brightnessMin,
    brightnessHigh: adjustments.brightnessMax,
    saturationFactor: getSaturationFactor(adjustments.saturation),
    contrastFactor: getContrastFactor(adjustments.contrast),
    spinWeights: getSpinWeights(adjustments.hueRotate)
  };
}

/** Whether a set of color adjustments changes any color. */
export function hasRasterColorAdjustments(adjustments: RasterColorAdjustments): boolean {
  return (Object.keys(DEFAULT_RASTER_COLOR_ADJUSTMENTS) as (keyof RasterColorAdjustments)[]).some(
    key => adjustments[key] !== DEFAULT_RASTER_COLOR_ADJUSTMENTS[key]
  );
}

const rasterColorModule = {
  name: 'rasterColor',
  fs: /* glsl */ `\
layout(std140) uniform rasterColorUniforms {
  float brightnessLow;
  float brightnessHigh;
  float saturationFactor;
  float contrastFactor;
  vec3 spinWeights;
} rasterColor;

// MapLibre GL JS's raster fragment shader, applied to an unpremultiplied color.
vec3 rasterColor_adjust(vec3 color) {
  vec3 rgb = vec3(
    dot(color, rasterColor.spinWeights.xyz),
    dot(color, rasterColor.spinWeights.zxy),
    dot(color, rasterColor.spinWeights.yzx)
  );
  float average = (color.r + color.g + color.b) / 3.0;
  rgb += (average - rgb) * rasterColor.saturationFactor;
  rgb = (rgb - 0.5) * rasterColor.contrastFactor + 0.5;
  return mix(vec3(rasterColor.brightnessLow), vec3(rasterColor.brightnessHigh), rgb);
}
`,
  source: /* wgsl */ `\
struct RasterColorUniforms {
  brightnessLow: f32,
  brightnessHigh: f32,
  saturationFactor: f32,
  contrastFactor: f32,
  spinWeights: vec3<f32>,
};

@group(0) @binding(auto) var<uniform> rasterColor: RasterColorUniforms;

// The GLSL function above, in WGSL.
fn rasterColor_adjust(color: vec3<f32>) -> vec3<f32> {
  var rgb = vec3<f32>(
    dot(color, rasterColor.spinWeights.xyz),
    dot(color, rasterColor.spinWeights.zxy),
    dot(color, rasterColor.spinWeights.yzx)
  );
  let average = (color.r + color.g + color.b) / 3.0;
  rgb += (average - rgb) * rasterColor.saturationFactor;
  rgb = (rgb - 0.5) * rasterColor.contrastFactor + 0.5;
  return mix(vec3<f32>(rasterColor.brightnessLow), vec3<f32>(rasterColor.brightnessHigh), rgb);
}
`,
  uniformTypes: {
    brightnessLow: 'f32',
    brightnessHigh: 'f32',
    saturationFactor: 'f32',
    contrastFactor: 'f32',
    spinWeights: 'vec3<f32>'
  },
  // Only the fragment shader uses this block (`GPUShaderStage.FRAGMENT`). A WebGPU device can have a
  // limit of 12 blocks in each stage.
  bindingLayout: [{name: 'rasterColor', group: 0, visibility: 2}]
} as const;

const glslInjection = {
  // MapLibre writes the adjusted color premultiplied, so a value pushed above 1 is clamped only
  // after the multiplication by alpha. Layers using this extension blend premultiplied colors
  // (`RASTER_COLOR_BLEND_PARAMETERS`) to draw the same.
  'fs:DECKGL_FILTER_COLOR': /* glsl */ `
  color.rgb = rasterColor_adjust(color.rgb) * color.a;
`
};

const wgslInjection = {
  // deck.gl's WGSL bitmap shader premultiplies the filtered color itself, and WebGPU draws with
  // premultiplied blending, so the adjusted color is clamped after the multiplication by alpha.
  'fs:DECKGL_FILTER_COLOR': /* wgsl */ `
  *color = vec4<f32>(rasterColor_adjust((*color).rgb), (*color).a);
`
};

/** The blending of layers using `RasterColorExtension`, whose shader outputs premultiplied colors. */
export const RASTER_COLOR_BLEND_PARAMETERS = {
  blendColorOperation: 'add',
  blendColorSrcFactor: 'one',
  blendColorDstFactor: 'one-minus-src-alpha',
  // WebGL sets both factors together; these are deck.gl's alpha factors.
  blendAlphaOperation: 'add',
  blendAlphaSrcFactor: 'one',
  blendAlphaDstFactor: 'one-minus-src-alpha'
} as const;

type RasterColorExtensionProps = {
  /** The color adjustments of the raster style layer. */
  rasterColorAdjustments?: RasterColorAdjustments;
  /** Gives the color adjustments at the zoom of each frame, in place of `rasterColorAdjustments`. */
  getRasterColorAdjustments?: ((zoom: number) => RasterColorAdjustments) | null;
  /** The zoom of the paint for a view in another zoom step (see `getZoomPaintZoom`). */
  zoomPaintGeneration?: {zoom: number} | null;
};

function isWebGPU(layer: Layer): boolean {
  return layer.context.device.type === 'webgpu';
}

/**
 * Applies a raster style layer's `raster-brightness-min`, `raster-brightness-max`,
 * `raster-saturation`, `raster-contrast` and `raster-hue-rotate` to a `BitmapLayer`, with the
 * formulas of MapLibre GL JS's raster shader, on WebGL and WebGPU.
 *
 * The adjusted colors are premultiplied, so the layer must blend with
 * `RASTER_COLOR_BLEND_PARAMETERS`. Added to a composite layer, the extension passes them to its
 * sublayers as `rasterColorBlendParameters`. On WebGPU they are deck.gl's default blending.
 */
export class RasterColorExtension extends LayerExtension {
  static extensionName = 'RasterColorExtension';
  static defaultProps = {
    rasterColorAdjustments: {type: 'object', value: DEFAULT_RASTER_COLOR_ADJUSTMENTS, compare: 1},
    getRasterColorAdjustments: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1}
  };

  getShaders(this: Layer<RasterColorExtensionProps>) {
    return {
      modules: [rasterColorModule],
      inject: isWebGPU(this) ? wgslInjection : glslInjection
    };
  }

  getSubLayerProps(this: CompositeLayer<RasterColorExtensionProps>, extension: this) {
    return {
      ...LayerExtension.prototype.getSubLayerProps.call(this, extension),
      rasterColorBlendParameters: RASTER_COLOR_BLEND_PARAMETERS
    };
  }

  draw(this: Layer<RasterColorExtensionProps>, options: Parameters<typeof getLayerPaintZoom>[1]) {
    const {getRasterColorAdjustments, rasterColorAdjustments} = this.props;
    const adjustments =
      getRasterColorAdjustments?.(getLayerPaintZoom(this, options)[0]) ??
      rasterColorAdjustments ??
      DEFAULT_RASTER_COLOR_ADJUSTMENTS;
    this.setShaderModuleProps({rasterColor: getRasterColorUniforms(adjustments)});
  }
}
