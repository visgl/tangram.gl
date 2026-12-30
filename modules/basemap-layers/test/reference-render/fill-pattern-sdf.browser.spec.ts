// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * A `fill-pattern` of an SDF image draws the shape of the image in `fill-color`, as in MapLibre
 * GL JS. The `sprites/sdf-disc` fixture holds one SDF image, a disc of radius 8 px in 32 x 32 px.
 * Each case draws two polygons that cover the view, each with its own `fill-color`, with both
 * renderers, and compares every pixel. With `VITE_FILL_PATTERN_SDF_OUTPUT=1`, the renders and the measured values of each case are
 * written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_FILL_PATTERN_SDF_OUTPUT === '1';

type SdfCase = {id: string; zoom: number; paint?: Record<string, unknown>};

const CASES: SdfCase[] = [
  {id: 'at an integer zoom', zoom: 3},
  // The image is 2^0.7 times its size.
  {id: 'scaled between integer zooms', zoom: 3.7},
  {id: 'translucent', zoom: 3, paint: {'fill-color': 'rgba(0, 90, 200, 0.6)', 'fill-opacity': 0.5}}
];

/**
 * The most pixels that may differ by more than 24 of 255 in a channel, as a share of the pixels that a
 * renderer draws. Measured: 0. With the colors of the image, as before: 0.96.
 */
const MAX_DIFFERENT_SHARE = 0.01;

function getStyle(paint: Record<string, unknown> = {}): any {
  const half = (west: number, color: string) => ({
    type: 'Feature',
    properties: {color},
    geometry: {
      type: 'Polygon',
      coordinates: [[[west, -60], [west + 60, -60], [west + 60, 60], [west, 60], [west, -60]]]
    }
  });
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      halves: {
        type: 'geojson',
        data: {type: 'FeatureCollection', features: [half(-60, '#cc2200'), half(0, '#0044cc')]}
      }
    },
    layers: [
      {
        id: 'halves',
        type: 'fill',
        source: 'halves',
        paint: {
          'fill-pattern': 'disc',
          'fill-color': ['get', 'color'],
          // The outline is compared in `fill-pattern-outline.browser.spec.ts`.
          'fill-antialias': false,
          ...paint
        }
      }
    ]
  };
}

describe('fill-pattern of an SDF image', () => {
  test.each(CASES)('$id', async ({id, zoom, paint}) => {
    const scene: ReferenceScene = {id: 'fill-pattern-sdf', style: 'ofm-positron', center: [0, 0], zoom};
    const style = getStyle(paint);
    const reference = await renderMapLibre(structuredClone(style), scene);
    const candidate = await renderBasemapLayer(structuredClone(style), scene);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    let drawn = 0;
    let different = 0;
    for (let index = 0; index < reference.pixels.length; index += 4) {
      const [a, b] = [reference, candidate].map(({pixels}) => [...pixels.slice(index, index + 3)]);
      const isDrawn = [a, b].some(color => color.some(channel => channel < 250));
      drawn += isDrawn ? 1 : 0;
      different += a.some((channel, axis) => Math.abs(channel - b[axis]) > 24) ? 1 : 0;
    }
    const share = different / drawn;
    if (OUTPUT) {
      await writeComparison(`fill-pattern-sdf-${id}`, [reference.pixels, candidate.pixels], {
        drawn,
        different,
        share
      });
    }
    expect(drawn, 'drawn pixels').toBeGreaterThan(5000);
    expect(share, 'share of different pixels').toBeLessThan(MAX_DIFFERENT_SHARE);
  }, 120_000);
});
