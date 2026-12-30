// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares the symbols of points near the edges of tiles with MapLibre GL JS's, on a map and on a
 * globe. The tiles of a source have a buffer, so more than one tile has these points. Only the tile
 * that a point is in draws its symbol. A second symbol makes a translucent one lighter, or draws the
 * text at its next anchor. With `VITE_BUFFER_POINTS_OUTPUT=1`, a comparison image of each case is
 * written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_BUFFER_POINTS_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

/** Four tiles of zoom 3 meet at longitude and latitude 0. The buffer of a tile is 11 degrees wide. */
const SCENE: ReferenceScene = {
  id: 'buffer-points-z3.3',
  style: 'ofm-positron',
  center: [8, 8],
  zoom: 3.3
};

/** One point in each quarter of the view. */
const POINTS = {
  'on an edge at a longitude': [0, 16],
  'in the buffers of three tiles': [11, 11],
  'on a corner of four tiles': [0, 0],
  'on an edge at a latitude': [16, 0]
};

const TRANSLUCENT = {'text-color': '#ffffff', 'text-opacity': 0.5, 'icon-opacity': 0.5};
const TEXT = {'text-field': 'HMH', 'text-font': ['Noto Sans Regular'], 'text-size': 24};
const ICON_AND_TEXT = {
  layout: {
    ...TEXT,
    'text-offset': [0, 1.5],
    'text-allow-overlap': true,
    'icon-image': 'plain',
    'icon-size': 3,
    'icon-allow-overlap': true
  },
  paint: TRANSLUCENT
};

const CASES = [
  {title: 'translucent icons and texts', symbols: ICON_AND_TEXT},
  {title: 'symbols of a source with a low maxzoom', source: {maxzoom: 1}, symbols: ICON_AND_TEXT},
  {title: 'symbols of a source with clusters', source: {cluster: true}, symbols: ICON_AND_TEXT},
  {
    title: 'texts with two anchors',
    symbols: {
      layout: {...TEXT, 'text-variable-anchor': ['left', 'right'], 'text-radial-offset': 0.5},
      paint: {'text-color': '#ffffff'}
    }
  }
];

/**
 * The most difference of the light in a quarter of the view, as a share of the light in the render of
 * MapLibre GL JS. Measured: 0.003.
 */
const MAX_DIFFERENCE = 0.03;

/** The light in each quarter of a view, in white pixels. */
function getLight(pixels: Uint8ClampedArray): number[] {
  const {width, height} = VIEWPORT;
  const light = [0, 0, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const quarter = (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
      light[quarter] += pixels[(y * width + x) * 4] / 255;
    }
  }
  return light;
}

async function getStyle({source, symbols}: Omit<(typeof CASES)[number], 'title'>): Promise<any> {
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: Object.values(POINTS).map(coordinates => ({
            type: 'Feature',
            properties: {},
            geometry: {type: 'Point', coordinates}
          }))
        },
        ...source
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {id: 'symbols', type: 'symbol', source: 'points', ...symbols}
    ]
  };
}

describe.each(['map', 'globe'])('points near the edges of tiles on a %s', place => {
  test.each(CASES)('$title', async ({title, ...symbolCase}) => {
    const isGlobe = place === 'globe';
    const style = {...(await getStyle(symbolCase)), ...(isGlobe && {projection: {type: 'globe'}})};
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    expect(reference.problems).toEqual([]);
    const [longitude, latitude] = SCENE.center;
    const candidate = isGlobe
      ? await renderGlobe(style, {longitude, latitude, zoom: SCENE.zoom})
      : (await renderBasemapLayer(style, SCENE)).pixels;
    const [expected, actual] = [reference.pixels, candidate].map(getLight);
    if (OUTPUT) {
      await writeComparison(`buffer points ${title} ${place}`, [reference.pixels, candidate], {
        expected,
        actual
      });
    }
    Object.keys(POINTS).forEach((name, index) => {
      expect.soft(expected[index], `light of the point ${name}`).toBeGreaterThan(100);
      expect
        .soft(actual[index] / expected[index], `share of the light of the point ${name}`)
        .toBeLessThan(1 + MAX_DIFFERENCE);
      expect.soft(actual[index] / expected[index]).toBeGreaterThan(1 - MAX_DIFFERENCE);
    });
  }, 120_000);
});
