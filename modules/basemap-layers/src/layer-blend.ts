// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {RenderPipelineParameters} from '@luma.gl/core';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';

/**
 * The output of a fragment of the texture of a layer, from its premultiplied color `S` and its alpha:
 * `S`, or a term of `hard-light`: the factor `1 - |2 S - alpha|` of the color below, or the light
 * `max(0, 2 S - alpha)` that is added to it.
 */
export type LayerBlendOutput = 'color' | 'factor' | 'light';

/** One draw of the texture of a layer. */
export type LayerBlendDraw = {
  output: LayerBlendOutput;
  parameters: Required<
    Pick<
      RenderPipelineParameters,
      | 'blendColorOperation'
      | 'blendColorSrcFactor'
      | 'blendColorDstFactor'
      | 'blendAlphaOperation'
      | 'blendAlphaSrcFactor'
      | 'blendAlphaDstFactor'
    >
  >;
};

type BlendFactor = NonNullable<RenderPipelineParameters['blendColorSrcFactor']>;

function createDraw(
  output: LayerBlendOutput,
  colorFactors: [source: BlendFactor, target: BlendFactor],
  alphaFactors: [source: BlendFactor, target: BlendFactor]
): LayerBlendDraw {
  return {
    output,
    parameters: {
      blendColorOperation: 'add',
      blendColorSrcFactor: colorFactors[0],
      blendColorDstFactor: colorFactors[1],
      blendAlphaOperation: 'add',
      blendAlphaSrcFactor: alphaFactors[0],
      blendAlphaDstFactor: alphaFactors[1]
    }
  };
}

const OVER: [BlendFactor, BlendFactor] = ['one', 'one-minus-src-alpha'];
const KEEP: [BlendFactor, BlendFactor] = ['zero', 'one'];
/** Draws the color where the map below is transparent. It also completes the alpha. */
const UNDER: [BlendFactor, BlendFactor] = ['one-minus-dst-alpha', 'one'];

/**
 * The draws that blend the texture of a layer with the map, by blend mode. deck.gl draws all layers
 * in one render pass, and a layer cannot read the target of that pass. So these are the modes that
 * the factors of the GPU can draw, for each alpha of the layer and of the map, with the results of
 * the shader of MapLibre GL JS. There is one exception: `raster-contrast` can make a color larger than
 * its alpha. The `light` of `hard-light` is then clamped, which is visible on a translucent map only.
 */
export const LAYER_BLEND_DRAWS = {
  normal: [createDraw('color', OVER, OVER)],
  multiply: [
    createDraw('color', ['dst', 'one-minus-src-alpha'], KEEP),
    createDraw('color', UNDER, UNDER)
  ],
  screen: [createDraw('color', ['one', 'one-minus-src'], OVER)],
  'plus-lighter': [createDraw('color', ['one', 'one'], ['one', 'one'])],
  exclusion: [createDraw('color', ['one-minus-dst', 'one-minus-src'], OVER)],
  // The color of the layer selects between multiply and screen, and both are linear in the color below.
  'hard-light': [
    createDraw('factor', ['zero', 'src'], KEEP),
    createDraw('light', ['dst-alpha', 'one'], KEEP),
    createDraw('color', UNDER, UNDER)
  ]
} as const satisfies Record<string, readonly LayerBlendDraw[]>;

/** A blend mode that `BasemapLayer` draws. */
export type LayerBlendMode = keyof typeof LAYER_BLEND_DRAWS;

/**
 * The `fill-layer-blend`, `line-layer-blend` or `raster-layer-blend` of a style layer. It is a constant
 * in the style specification. A mode that needs the color below the layer in the shader, and an
 * unknown one, are `normal`.
 */
export function getLayerBlendMode({type, paint}: BasemapStyleLayer): LayerBlendMode {
  if (type !== 'fill' && type !== 'line' && type !== 'raster') {
    return 'normal';
  }
  const mode: unknown = paint?.[`${type}-layer-blend`];
  return typeof mode === 'string' && Object.hasOwn(LAYER_BLEND_DRAWS, mode)
    ? (mode as LayerBlendMode)
    : 'normal';
}
