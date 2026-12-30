// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Compares the dashes of a line with those of MapLibre GL JS, at rest and while they fade between two integer zooms. */

import {describe, expect, test} from 'vitest';
import {
  deviceType,
  drawMapLibre,
  drawTile,
  type FadeScene,
  getDeck,
  getDifference,
  SIZE,
  toLngLat
} from './crossfade-comparison';

/** Lines in this tile, in pixels from its middle at zoom 5. */
const LINES = [
  [[-64, -20], [64, -20]],
  [[-64, 30], [0, 6], [64, 40]]
];

/** Another pattern at each integer zoom. */
const STEPPED_DASHES = [
  'step', ['zoom'], ['literal', [1, 2]], 5, ['literal', [3, 1]], 6, ['literal', [4, 1, 1, 1]]
];
/**
 * Dashes that a line gets at zoom 5, and dashes that it loses there. The solid line has the period of
 * the dashes, as MapLibre makes the ends of the dashes softer for a shorter one.
 */
const NEW_DASHES = ['step', ['zoom'], ['literal', [3, 0]], 5, ['literal', [2, 1]]];
const OLD_DASHES = ['step', ['zoom'], ['literal', [2, 1]], 5, ['literal', [3, 0]]];
const PAINT = {'line-color': '#000000', 'line-width': 8};

const FEATURES = LINES.map(line => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'LineString', coordinates: line.map(toLngLat)}
}));

const getScene = (paint: Record<string, unknown>, layout?: Record<string, unknown>): FadeScene => ({
  layer: {type: 'line', layout, paint: {...PAINT, ...paint}},
  features: FEATURES
});

describe(`${deviceType}: cross-fade of line-dasharray`, () => {
  // The share of the difference on an Apple M1 Max: 0.008 to 0.052.
  test.each([
    ['butt', 'a wide line', 8, [2, 1]],
    ['butt', 'a thin line', 2, [1, 1.5]],
    ['round', 'a wide line', 8, [2, 1]],
    ['round', 'a thin line', 2, [1, 1.5]]
  ])('with %s caps, draws the dashes of %s at rest', async (cap, _name, width, dashes) => {
    const scene = getScene({'line-width': width, 'line-dasharray': dashes}, {'line-cap': cap});
    const expected = await drawMapLibre(scene, [5.9], 0);
    const image = await drawTile(scene, [{zoom: 5.9, now: 300}]);
    expect(getDifference(expected, image)).toBeLessThan(0.08);
  });

  test.each([
    ['butt', 'a pattern for each zoom', 'in', 4.9, 5.1, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'in', 4.9, 5.9, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'out', 6.2, 5.1, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'out', 6.2, 5.9, STEPPED_DASHES],
    ['butt', 'one pattern', 'in', 4.9, 5.1, [2, 1]],
    ['butt', 'new dashes', 'in', 4.9, 5.9, NEW_DASHES],
    ['butt', 'old dashes', 'in', 4.9, 5.1, OLD_DASHES],
    ['round', 'a pattern for each zoom', 'in', 4.9, 5.1, STEPPED_DASHES],
    ['round', 'a pattern for each zoom', 'out', 6.2, 5.9, STEPPED_DASHES],
    ['round', 'one pattern', 'out', 6.2, 5.9, [2, 1]]
  ])(
    'with %s caps, mixes %s after a zoom %s from %s to %s',
    async (cap, _name, _direction, before, zoom, dashes) => {
      const scene = getScene({'line-dasharray': dashes}, {'line-cap': cap});
      const expected = await drawMapLibre(scene, [before, zoom]);
      const image = await drawTile(scene, [{zoom: before}, {zoom}]);
      expect(getDifference(expected, image)).toBeLessThan(0.08);
    }
  );

  test('shows only the dashes of its integer zoom after the fade', async () => {
    const scene = getScene({'line-dasharray': STEPPED_DASHES});
    const atRest = await drawTile(scene, [{zoom: 5.1, now: 300}]);
    expect(await drawTile(scene, [{zoom: 4.9}, {zoom: 5.1}, {zoom: 5.1, now: 300}])).toEqual(atRest);
    expect(getDifference(await drawTile(scene, [{zoom: 4.9}, {zoom: 5.1}]), atRest)).toBeGreaterThan(1);
  });

  test('picks the dashes that it mixes', async () => {
    const scene = getScene({'line-dasharray': [2, 2]});
    const pixels = await drawTile(scene, [{zoom: 4.9}, {zoom: 5.1}]);
    const y = Math.round(SIZE / 2 + LINES[0][0][1] * 2 ** 0.1);
    // How dark each pixel of the row is, 0 to 255.
    const row = Array.from({length: SIZE}, (_, x) => 255 - pixels[(y * SIZE + x) * 4]);
    const picked: number[] = [];
    // The middle of dashes and gaps, without their edges.
    const places = row.flatMap((_, x) => {
      const values = row.slice(Math.max(x - 3, 0), x + 4);
      return x % 4 === 0 && values.every(value => value === row[x]) ? [x] : [];
    });
    for (const x of places) {
      if (await getDeck().pickObjectAsync({x, y})) {
        picked.push(x);
      }
    }
    expect(picked.length).toBeGreaterThan(5);
    expect(picked).toEqual(places.filter(x => row[x] > 200));
  });

  test('draws the same mix with the sublayers of the zoom before', async () => {
    // A tile can keep them for some frames after the view crosses an integer zoom.
    const scene = getScene({'line-dasharray': STEPPED_DASHES});
    for (const [before, zoom, tileZoom] of [[4.9, 5.25, 4], [6.1, 5.75, 6]]) {
      const expected = await drawTile(scene, [{zoom: before}, {zoom}]);
      const image = await drawTile(scene, [{zoom: before}, {zoom, tileZoom}]);
      expect(getDifference(expected, image)).toBeLessThan(0.01);
    }
  });
});
