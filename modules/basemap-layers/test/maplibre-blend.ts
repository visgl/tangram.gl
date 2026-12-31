// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {LayerBlendMode} from '../src/layer-blend';

/** A color with premultiplied alpha, from 0 to 1. */
export type PremultipliedColor = [red: number, green: number, blue: number, alpha: number];

/**
 * The result of a blend mode for one premultiplied channel, `s` of the layer and `d` of the map, with
 * their alphas: the formulas of `layer_composite.fragment.glsl` and `color_mode.ts` of MapLibre GL JS.
 */
const CHANNEL_FORMULAS: Record<
  LayerBlendMode,
  (s: number, d: number, sourceAlpha: number, targetAlpha: number) => number
> = {
  normal: (s, d, as) => s + (1 - as) * d,
  multiply: (s, d, as, ab) => (1 - ab) * s + (1 - as) * d + s * d,
  screen: (s, d) => s + d - s * d,
  'plus-lighter': (s, d) => Math.min(s + d, 1),
  exclusion: (s, d) => s + d - 2 * s * d,
  'hard-light': (s, d, as, ab) =>
    2 * s < as
      ? (1 - ab) * s + (1 - as) * d + 2 * s * d
      : s + d + ab * s + as * d - as * ab - 2 * s * d
};

/** Blends the color of a layer with the color of the map as MapLibre GL JS does. */
export function blendAsMapLibre(
  mode: LayerBlendMode,
  source: PremultipliedColor,
  target: PremultipliedColor
): PremultipliedColor {
  const [sourceAlpha, targetAlpha] = [source[3], target[3]];
  const [red, green, blue] = [0, 1, 2].map(channel =>
    CHANNEL_FORMULAS[mode](source[channel], target[channel], sourceAlpha, targetAlpha)
  );
  const alpha =
    mode === 'plus-lighter'
      ? Math.min(sourceAlpha + targetAlpha, 1)
      : sourceAlpha + targetAlpha * (1 - sourceAlpha);
  return [red, green, blue, alpha];
}
