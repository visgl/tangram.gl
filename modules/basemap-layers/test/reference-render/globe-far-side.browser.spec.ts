// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares lines around a globe with MapLibre GL JS's. Both renderers draw the near side only, and a
 * line that goes past the horizon ends at the limb. `BasemapLayer` used to draw parts of the lines of
 * the far side, where their segments are shorter than the line is wide.
 *
 * The scenes have no network data: each is one line layer over one GeoJSON source, on white. With
 * `VITE_GLOBE_FAR_SIDE_OUTPUT=1`, a comparison image of each is written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GLOBE_FAR_SIDE_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

const {width: WIDTH, height: HEIGHT} = VIEWPORT;

/** A path with short segments and sharp turns around the world, as a coast has. */
function createCoast(latitude: number): number[][] {
  const path: number[][] = [];
  let longitude = -179;
  for (let index = 0; longitude < 179; index++) {
    path.push([longitude, latitude + 1.5 * Math.sin(index * 2.3) + Math.sin(index * 4.1)]);
    longitude += 1 + 0.9 * Math.sin(index * 5);
  }
  return path;
}

const COASTS = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'MultiLineString',
    coordinates: [-75, -60, -45, -30, -15, 0, 15, 30, 45, 60, 75].map(createCoast)
  }
};

type Scene = {
  title: string;
  view?: {latitude?: number; zoom?: number; pitch?: number; bearing?: number};
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};

const ROUND = {'line-cap': 'round', 'line-join': 'round'};

// The views are south of the equator: `BasemapLayer` draws a cap on the north pole.
const SCENES: Scene[] = [
  {title: 'coasts'},
  {title: 'coasts with round joins and a blur', layout: ROUND, paint: {'line-blur': 0.5}},
  {title: 'wide coasts', layout: ROUND, paint: {'line-width': 8}},
  {title: 'coasts in a tilted view', view: {latitude: -30, pitch: 50, bearing: 30}, layout: ROUND}
];

/** How much a pixel of the red lines differs from the white page, from 0 to 255. */
const getStrength = (pixels: Uint8ClampedArray, x: number, y: number) =>
  255 - pixels[4 * (y * WIDTH + x) + 1];

/**
 * The number of pixels with a line in `pixels` that are more than two pixels away from each line of
 * `others`. The renderers have different joins and smooth edges, which are not farther away.
 */
function countOtherLines(pixels: Uint8ClampedArray, others: Uint8ClampedArray): number {
  const offsets = [-2, -1, 0, 1, 2];
  let count = 0;
  for (let y = 2; y < HEIGHT - 2; y++) {
    for (let x = 2; x < WIDTH - 2; x++) {
      if (
        getStrength(pixels, x, y) > 64 &&
        offsets.every(dy => offsets.every(dx => getStrength(others, x + dx, y + dy) < 16))
      ) {
        count++;
      }
    }
  }
  return count;
}

test.each(SCENES)('$title', async ({title, view, layout = {}, paint}) => {
  const {latitude, zoom, pitch, bearing} = {latitude: -20, zoom: 1.2, pitch: 0, bearing: 0, ...view};
  const style: any = {
    version: 8,
    projection: {type: 'globe'},
    sources: {data: {type: 'geojson', data: COASTS}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'layer',
        source: 'data',
        type: 'line',
        layout,
        paint: {'line-color': '#ff0000', 'line-width': 2, ...paint}
      }
    ]
  };
  const scene: ReferenceScene = {id: 'globe-far-side', style: 'ofm-positron', center: [0, latitude], zoom};
  const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
  expect(reference.problems).toEqual([]);
  const candidate = await renderGlobe(style, {longitude: 0, latitude, zoom, pitch, bearing});
  const differences = {
    added: countOtherLines(candidate, reference.pixels),
    missing: countOtherLines(reference.pixels, candidate)
  };
  if (OUTPUT) {
    await writeComparison(`globe far side ${title}`, [reference.pixels, candidate], differences);
  }
  // The reference draws something: the test does not compare two empty pages.
  const blank = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
  expect(countOtherLines(reference.pixels, blank)).toBeGreaterThan(1000);
  // At the limb, a stroke is narrower than a pixel. MapLibre GL JS draws it as single strong pixels, and
  // `BasemapLayer` as pale ones. A line of the far side adds hundreds of pixels.
  expect(differences.added).toBeLessThan(20);
  expect(differences.missing).toBeLessThan(60);
}, 120_000);
