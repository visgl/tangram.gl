// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Labels with halos of their own, against MapLibre GL JS. Each label of a grid has another halo
 * color, width and blur, or none, and overlaps the next one of its row. Both renderers draw the
 * same glyphs over black, so their pixels are compared one by one. With
 * `VITE_LABEL_HALOS_OUTPUT=1`, the renders and the measured values are written to `__output__/`.
 *
 * Both renderers draw the first label of a row last. `BasemapLayer` does so with all labels, and
 * MapLibre with labels at the same height, unless the style sets `symbol-z-order`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LABEL_HALOS_OUTPUT === '1';

/** The view shows one tile: MapLibre draws the labels of each tile after those of the last one. */
const SCENE: ReferenceScene = {
  id: 'label-halos',
  style: 'ofm-positron',
  center: [11.25, 11.1784],
  zoom: 4
};

const COLUMNS = 6;
const ROWS = 8;

async function getStyle(): Promise<any> {
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const [longitude, latitude] = SCENE.center;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
  const features = Array.from({length: COLUMNS * ROWS}, (_, index) => ({
    type: 'Feature',
    properties: {
      // A label without a halo has a transparent one: when the widths come from the features,
      // MapLibre draws a faint halo for a width of 0.
      color: index % 6 ? `hsl(${(index * 67) % 360}, 100%, 50%)` : 'transparent',
      width: Math.max(1, index % 6) * 0.9,
      blur: index % 4 === 3 ? 1 : 0
    },
    geometry: {
      type: 'Point',
      coordinates: viewport.unproject([
        60 + (index % COLUMNS) * 78,
        40 + Math.floor(index / COLUMNS) * 62
      ])
    }
  }));
  return {
    version: 8,
    glyphs,
    sources: {labels: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'labels',
        type: 'symbol',
        source: 'labels',
        layout: {
          'text-field': 'Halo',
          'text-font': ['Noto Sans Regular'],
          'text-size': 40,
          'text-allow-overlap': true
        },
        paint: {
          'text-color': '#ffffff',
          'text-halo-color': ['get', 'color'],
          'text-halo-width': ['get', 'width'],
          'text-halo-blur': ['get', 'blur']
        }
      }
    ]
  };
}

test('draws the halo of each label as MapLibre GL JS does', async () => {
  const style = await getStyle();
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const candidate = await renderBasemapLayer(style, SCENE);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);

  let inked = 0;
  let different = 0;
  for (let i = 0; i < reference.pixels.length; i += 4) {
    const differences = [0, 1, 2].map(k => Math.abs(reference.pixels[i + k] - candidate.pixels[i + k]));
    inked += Math.max(...reference.pixels.slice(i, i + 3)) > 20 ? 1 : 0;
    different += Math.max(...differences) > 48 ? 1 : 0;
  }
  const measured = {inked, different, share: different / inked};
  if (OUTPUT) {
    await writeComparison('label-halos', [reference.pixels, candidate.pixels], measured);
  }
  expect(inked).toBeGreaterThan(20_000);
  expect(measured.share, JSON.stringify(measured)).toBeLessThan(0.01);
}, 120_000);
