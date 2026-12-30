// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares the poles of a globe with MapLibre GL JS's. Web Mercator tiles end at latitude 85.05: each
 * renderer draws the first and the last row of tiles up to the poles, with the fills and the pixels that
 * they have on that edge. Before, `BasemapLayer` drew a cap in a guessed color at the north pole, and only the
 * background at the south pole.
 *
 * The scenes have no network data. With `VITE_GLOBE_POLES_OUTPUT=1`, a comparison image of each is written to
 * `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {FIXTURE_ROOT} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GLOBE_POLES_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

/** The difference of a channel that counts. The pole in the color of the page changes one by 102. */
const THRESHOLD = 40;

/** Two areas that go on past the edge of the tiles, at a pole. */
const getAreas = (side: number) => ({
  type: 'geojson',
  data: {
    type: 'MultiPolygon',
    coordinates: [[-60, -10], [30, 70]].map(([west, east]) => [
      [[west, 60], [east, 60], [east, 88], [west, 88], [west, 60]].map(([x, y]) => [x, side * y])
    ])
  }
});

type Scene = {
  title: string;
  getSource: (side: number) => object;
  layer: object;
  /**
   * The most pixels that can differ by more than `THRESHOLD`. They are at the edges of the colors, which
   * only one of the renderers blends.
   */
  limit: number;
};

const SCENES: Scene[] = [
  {
    title: 'a translucent fill',
    getSource: getAreas,
    layer: {type: 'fill', paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4}},
    limit: 400
  },
  {
    title: 'the tiles of a raster source',
    getSource: () => ({
      type: 'raster',
      tileSize: 256,
      // A band along the north and the south edge has two colors.
      tiles: [`${location.origin}/${FIXTURE_ROOT}/globe-poles/bands.png`]
    }),
    layer: {type: 'raster', paint: {'raster-fade-duration': 0}},
    limit: 900
  }
];

/** The number of pixels with a channel that differs by more than `THRESHOLD`. */
function countDifferences(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let count = 0;
  for (let index = 0; index < a.length; index += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a[index + channel] - b[index + channel]) > THRESHOLD)) {
      count++;
    }
  }
  return count;
}

const CASES = SCENES.flatMap(scene =>
  ([['north', 1], ['south', -1]] as const).map(([pole, side]) => ({...scene, pole, side}))
);

test.each(CASES)('$title, at the $pole pole', async ({title, pole, side, getSource, layer, limit}) => {
  const style: any = {
    version: 8,
    projection: {type: 'globe'},
    sources: {data: getSource(side)},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'layer', source: 'data', ...layer}
    ]
  };
  // The circle of latitude 85.05 has a radius of 135 pixels here.
  const [longitude, latitude, zoom] = [20, side * 84, 1];
  const scene: ReferenceScene = {id: 'globe-poles', style: 'ofm-positron', center: [longitude, latitude], zoom};
  const reference = await renderMapLibre(structuredClone(style), scene);
  expect(reference.problems).toEqual([]);
  const candidate = await renderGlobe(style, {longitude, latitude, zoom});
  const difference = countDifferences(reference.pixels, candidate);
  if (OUTPUT) {
    await writeComparison(`globe poles ${title} ${pole}`, [reference.pixels, candidate], {difference});
  }
  // The reference draws something: the test does not compare two empty pages.
  const blank = new Uint8ClampedArray(VIEWPORT.width * VIEWPORT.height * 4).fill(255);
  expect(countDifferences(reference.pixels, blank)).toBeGreaterThan(40_000);
  expect(difference).toBeLessThanOrEqual(limit);
}, 120_000);
