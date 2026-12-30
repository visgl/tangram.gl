// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Which of two labels that overlap is on top, against MapLibre GL JS: with both labels in one tile,
 * and with one label in each of two tiles. Each label has a halo in its own color. MapLibre draws
 * the tiles one after the other, from north to south and then from west to east, and orders only the
 * labels of one tile by their `y` on the screen. `BasemapLayer` orders the labels of all tiles
 * together, so that the edges of the tiles are not visible.
 */

import {describe, expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const ZOOM = 3;
const PITCH = 50;
/** Degrees of longitude for one pixel in the middle of the view. */
const STEP = 360 / (512 * 2 ** ZOOM);

/**
 * The point between the two labels, how many pixels the southern label is to the east of the
 * northern one, and the label that MapLibre draws on top. The tiles meet at the equator and at a
 * longitude of 45 degrees.
 */
const CASES: {id: string; center: [number, number]; east: number; maplibre: string}[] = [
  {id: 'two labels in one tile', center: [22.5, 20], east: 0, maplibre: 'south'},
  {id: 'a northern and a southern tile', center: [22.5, 0], east: 0, maplibre: 'south'},
  {id: 'the southern label in the eastern tile', center: [45, 20], east: 16, maplibre: 'south'},
  // MapLibre draws the eastern tile last.
  {id: 'the southern label in the western tile', center: [45, 20], east: -16, maplibre: 'north'}
];

/** A red label in the north and a blue one in the south; the first one of the source is `first`. */
async function getStyle(
  [longitude, latitude]: [number, number],
  east: number,
  first: 'north' | 'south'
): Promise<any> {
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  const features = [
    {color: '#ff0000', x: -east / 2, y: 7},
    {color: '#0000ff', x: east / 2, y: -7}
  ].map(({color, x, y}) => ({
    type: 'Feature',
    properties: {color},
    geometry: {type: 'Point', coordinates: [longitude + x * STEP, latitude + y * STEP]}
  }));
  return {
    version: 8,
    glyphs,
    sources: {
      labels: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: first === 'north' ? features : features.reverse()
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'labels',
        type: 'symbol',
        source: 'labels',
        layout: {
          'text-field': 'HMH',
          'text-font': ['Noto Sans Bold'],
          'text-size': 40,
          'text-allow-overlap': true
        },
        paint: {
          'text-color': ['get', 'color'],
          'text-halo-color': ['get', 'color'],
          'text-halo-width': 3
        }
      }
    ]
  };
}

/** The label with the larger visible area: the labels have the same size, and one covers the other. */
function getTopLabel(pixels: Uint8ClampedArray): string {
  let [north, south] = [0, 0];
  for (let i = 0; i < pixels.length; i += 4) {
    // The space around a globe is not red or blue.
    north += Math.max(0, pixels[i] - pixels[i + 1] - pixels[i + 2]) * pixels[i + 3];
    south += Math.max(0, pixels[i + 2] - pixels[i + 1] - pixels[i]) * pixels[i + 3];
  }
  const share = north / (north + south);
  return share > 0.53 ? 'north' : share < 0.47 ? 'south' : `no clear order: ${share.toFixed(3)}`;
}

/** Each case with each order of the labels in the source. */
const TESTS = CASES.flatMap(testCase =>
  (['north', 'south'] as const).map(first => ({...testCase, first}))
);

describe.each(['map', 'globe'] as const)('the label on top on a %s', place => {
  const renderGlobe = createGlobeRenderer();

  test.each(TESTS)(
    '$id, with the $first label first in the source',
    async ({center, east, maplibre, first}) => {
      const scene: ReferenceScene = {id: 'order', style: 'ofm-positron', center, zoom: ZOOM};
      const [longitude, latitude] = center;
      const style = await getStyle(center, east, first);
      if (place === 'globe') {
        style.projection = {type: 'globe'};
      }
      const reference = await renderMapLibre(structuredClone(style), scene, {pitch: PITCH});
      const candidate =
        place === 'globe'
          ? await renderGlobe(style, {longitude, latitude, zoom: ZOOM, pitch: PITCH})
          : (await renderBasemapLayer(style, scene, {}, {pitch: PITCH})).pixels;
      expect(reference.problems).toEqual([]);
      // The lower label on the screen, for each order in the source.
      expect(getTopLabel(candidate)).toBe('south');
      expect(getTopLabel(reference.pixels)).toBe(maplibre);
    },
    120_000
  );
});
