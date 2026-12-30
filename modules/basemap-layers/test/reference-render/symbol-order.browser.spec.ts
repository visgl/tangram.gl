// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The draw order of symbols that overlap (`symbol-z-order` and `symbol-sort-key`), and the symbols
// that are placed where they cannot, compared with MapLibre GL JS: the visible area of each symbol.

import {expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
const [LONGITUDE, LATITUDE] = SCENE.center;
/** Degrees of longitude and latitude per pixel at the center of the scene. */
const STEP_X = 360 / (512 * 2 ** SCENE.zoom);
const STEP_Y = STEP_X * Math.cos((LATITUDE * Math.PI) / 180);

/** Three symbols that overlap, with their color, their place in pixels and their sort key. */
const SYMBOLS = [
  {color: '#00ff00', x: 0, y: 0, key: 2},
  {color: '#ff0000', x: 6, y: -9, key: 3},
  {color: '#0000ff', x: -8, y: 8, key: 1}
];

const CASES: Record<string, {layout: Record<string, unknown>; bearing?: number}> = {
  'by the height on the screen': {layout: {}},
  'by the height on the screen of a turned map': {layout: {}, bearing: 150},
  'by the sort key': {layout: {'symbol-sort-key': ['get', 'key']}},
  'by the height with a sort key': {
    layout: {'symbol-sort-key': ['get', 'key'], 'symbol-z-order': 'viewport-y'}
  },
  'in the order of the source': {layout: {'symbol-z-order': 'source'}},
  'the lowest symbol without overlap': {
    layout: {'symbol-z-order': 'viewport-y', 'text-allow-overlap': false}
  },
  'the first symbol without overlap': {layout: {'text-allow-overlap': false}}
};

/** The area of each of the three colors. */
function getAreas(pixels: Uint8ClampedArray): number[] {
  const areas = [0, 0, 0];
  for (let i = 0; i < pixels.length; i++) {
    if (i % 4 < 3) {
      areas[i % 4] += pixels[i] / 255;
    }
  }
  return areas;
}

test.each(Object.keys(CASES))('draws or places symbols %s, as MapLibre', async name => {
  const {layout, bearing = 0} = CASES[name];
  const reference = await loadReferenceStyle(SCENE.style);
  const style: any = {
    version: 8,
    glyphs: reference.glyphs,
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: SYMBOLS.map(({x, y, ...properties}) => ({
            type: 'Feature',
            properties,
            geometry: {
              type: 'Point',
              coordinates: [LONGITUDE + x * STEP_X, LATITUDE - y * STEP_Y]
            }
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'points',
        layout: {
          'text-field': 'HMH',
          'text-font': ['Noto Sans Bold'],
          'text-size': 40,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': ['get', 'color']}
      }
    ]
  };
  const render = await renderBasemapLayer(structuredClone(style), SCENE, {}, {bearing});
  const candidate = getAreas(render.pixels);
  const maplibre = getAreas((await renderMapLibre(structuredClone(style), SCENE, {bearing})).pixels);
  const largest = Math.max(...maplibre);
  expect(largest).toBeGreaterThan(300);
  candidate.forEach((area, i) => {
    expect(Math.abs(area - maplibre[i]) / largest).toBeLessThan(0.06);
  });
}, 120_000);
