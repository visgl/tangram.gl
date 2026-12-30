// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {type Layer, LayerExtension} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import type {PaintByZoom} from './paint-by-zoom';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {getLayerPaintZoom, type ZoomPaintExtensionProps} from './zoom-paint-extension';

/** The props that `PaintTintExtension` adds to a layer. */
export type PaintTintExtensionProps = {
  /** Gives a color, RGBA in 0-1, at the zoom of each frame, which multiplies that of the layer. */
  paintTintAtZoom?: PaintByZoom<number[]> | null;
};

const OPAQUE_WHITE = [1, 1, 1, 1];

const paintTintPlugin = createShaderInjectionPlugin({
  name: 'paintTint',
  fs: /* glsl */ `\
layout(std140) uniform paintTintUniforms {
  vec4 color;
} paintTint;
`,
  uniformTypes: {color: 'vec4<f32>'},
  inject: {'fs:DECKGL_FILTER_COLOR': {order: -1, injection: '  color *= paintTint.color;\n'}}
});

const paintTintWGSL: ShaderPlugin = {
  name: 'paintTint',
  module: {
    name: 'paintTint',
    source: /* wgsl */ `
struct PaintTintUniforms { color: vec4<f32> };
@group(0) @binding(auto) var<uniform> paintTint: PaintTintUniforms;
`,
    uniformTypes: {color: 'vec4<f32>'}
  },
  injections: [
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: -1,
      wgsl: '  *color *= paintTint.color;\n'
    }
  ]
};

/** Multiplies the color of a layer by a paint value at the zoom of each frame. */
export class PaintTintExtension extends LayerExtension {
  static extensionName = 'PaintTintExtension';
  static defaultProps = {
    paintTintAtZoom: {type: 'function', value: null, ignore: false, optional: true},
    zoomPaintGeneration: {type: 'object', value: null, compare: 1}
  };

  getShaders(this: Layer) {
    return {plugins: [this.context.device.type === 'webgpu' ? paintTintWGSL : paintTintPlugin]};
  }

  draw(
    this: Layer<PaintTintExtensionProps & ZoomPaintExtensionProps>,
    options: Parameters<typeof getLayerPaintZoom>[1]
  ): void {
    const color = this.props.paintTintAtZoom?.(getLayerPaintZoom(this, options)[0]) ?? OPAQUE_WHITE;
    this.setShaderModuleProps({paintTint: {color}} as any);
  }
}
