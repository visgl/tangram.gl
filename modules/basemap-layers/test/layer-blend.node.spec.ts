// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {
  getLayerBlendMode,
  LAYER_BLEND_DRAWS,
  type LayerBlendDraw,
  type LayerBlendMode
} from '../src/layer-blend';
import {LayerOpacities} from '../src/layer-opacity-layer';
import {blendAsMapLibre, type PremultipliedColor} from './maplibre-blend';

/** The value of a blend factor for one channel, `c` of the source and `d` of the target. */
function getFactor(factor: string, c: number, sourceAlpha: number, d: number, targetAlpha: number) {
  const values: Record<string, number> = {
    zero: 0,
    one: 1,
    src: c,
    dst: d,
    'src-alpha': sourceAlpha,
    'dst-alpha': targetAlpha
  };
  const name = factor.replace('one-minus-', '');
  expect(values, factor).toHaveProperty(name);
  return name === factor ? values[name] : 1 - values[name];
}

/** Draws as a GPU with fixed blending: `source * factor + target * factor`, from 0 to 1. */
function drawLayer(
  draws: readonly LayerBlendDraw[],
  source: PremultipliedColor,
  target: PremultipliedColor
): PremultipliedColor {
  const sourceAlpha = source[3];
  return draws.reduce<PremultipliedColor>((below, {output, parameters}) => {
    const color = source.map((value, channel) => {
      if (channel === 3 || output === 'color') return value;
      return output === 'factor'
        ? 1 - Math.abs(2 * value - sourceAlpha)
        : Math.max(0, 2 * value - sourceAlpha);
    });
    return below.map((d, channel) => {
      const isAlpha = channel === 3;
      const [sourceFactor, targetFactor] = isAlpha
        ? [parameters.blendAlphaSrcFactor, parameters.blendAlphaDstFactor]
        : [parameters.blendColorSrcFactor, parameters.blendColorDstFactor];
      const c = color[channel];
      const value =
        c * getFactor(sourceFactor, c, sourceAlpha, d, below[3]) +
        d * getFactor(targetFactor, c, sourceAlpha, d, below[3]);
      return Math.min(Math.max(value, 0), 1);
    }) as PremultipliedColor;
  }, target);
}

const LEVELS = [0, 0.1, 0.25, 0.5, 0.7, 1];

describe('the draws of a blend mode', () => {
  test.each(Object.keys(LAYER_BLEND_DRAWS) as LayerBlendMode[])(
    'give the colors of MapLibre GL JS for %s, for each alpha of the layer and the map',
    mode => {
      let largest = 0;
      for (const sourceAlpha of LEVELS) {
        for (const targetAlpha of LEVELS) {
          for (const c of LEVELS) {
            // Another level in each channel.
            const source = [c, 1 - c, c / 2].map(value => value * sourceAlpha);
            for (const d of LEVELS) {
              const target = [d, d / 3, 1 - d].map(value => value * targetAlpha);
              const colors = [
                [...source, sourceAlpha] as PremultipliedColor,
                [...target, targetAlpha] as PremultipliedColor
              ] as const;
              const actual = drawLayer(LAYER_BLEND_DRAWS[mode], ...colors);
              const expected = blendAsMapLibre(mode, ...colors);
              actual.forEach((value, channel) => {
                largest = Math.max(largest, Math.abs(value - expected[channel]));
              });
            }
          }
        }
      }
      expect(largest).toBeLessThan(1e-9);
    }
  );
});

describe('getLayerBlendMode', () => {
  const getMode = (type: string, paint?: object) =>
    getLayerBlendMode({id: 'layer', type, paint} as any);

  test('reads the property of each type', () => {
    expect(getMode('fill', {'fill-layer-blend': 'multiply'})).toBe('multiply');
    expect(getMode('line', {'line-layer-blend': 'hard-light'})).toBe('hard-light');
    expect(getMode('raster', {'raster-layer-blend': 'plus-lighter'})).toBe('plus-lighter');
  });

  test('is normal without the property, and for a value that does not draw', () => {
    expect(getMode('fill')).toBe('normal');
    expect(getMode('fill', {'line-layer-blend': 'multiply'})).toBe('normal');
    expect(getMode('circle', {'circle-layer-blend': 'multiply'})).toBe('normal');
    // These need the color below the layer in the shader.
    for (const mode of ['overlay', 'darken', 'hue', 'toString', ['literal', 'multiply'], null]) {
      expect(getMode('fill', {'fill-layer-blend': mode})).toBe('normal');
    }
  });
});

describe('LayerOpacities with a blend mode', () => {
  const createLayer = (paint: object) => ({id: 'layer', type: 'fill', paint}) as any;

  test('has the style layers with a mode that is not normal', () => {
    const opacities = new LayerOpacities(
      [
        createLayer({}),
        createLayer({'fill-layer-blend': 'screen'}),
        createLayer({'fill-layer-blend': 'normal'}),
        createLayer({'fill-layer-blend': 'multiply', 'fill-layer-opacity': 0.5})
      ],
      5
    );
    expect([0, 1, 2, 3].map(index => opacities.has(index))).toEqual([false, true, false, true]);
    expect([0, 1, 2, 3].map(index => opacities.getBlendMode(index))).toEqual([
      'normal',
      'screen',
      'normal',
      'multiply'
    ]);
    expect([0, 1, 2, 3].map(index => opacities.getOpacity(index))).toEqual([1, 1, 1, 0.5]);
  });

  test('is empty without one', () => {
    const layers = [createLayer({'fill-layer-blend': 'normal'}), createLayer({'fill-layer-blend': 'hue'})];
    expect(new LayerOpacities(layers, 5).isEmpty).toBe(true);
  });
});
