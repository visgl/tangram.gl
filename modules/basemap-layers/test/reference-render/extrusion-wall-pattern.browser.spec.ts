// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The image of a `fill-extrusion-pattern` is at the same place on each wall as in MapLibre GL JS, and it is
 * not mirrored. The `sprites/quarters` fixture holds one image with four colors, a quarter for each. Each case draws
 * buildings from the tiles of a GeoJSON source with both renderers: one with walls of different lengths,
 * one with a hole, and one over the edge of a tile. With `VITE_EXTRUSION_WALL_PATTERN_OUTPUT=1`, the renders and
 * the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_EXTRUSION_WALL_PATTERN_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

type Point = [x: number, y: number];

/** The zoom of the tiles, and the width of their buffers in pixels at this zoom. */
const ZOOM = 5;
const BUFFER = 16;
const WORLD = 512 * 2 ** ZOOM;
/** A corner of four tiles, in pixels of the world. */
const CORNER: Point = [17 * 512, 15 * 512];

/** The longitude and the latitude of a place, in pixels from the corner of the tiles. */
function toLngLat([x, y]: Point): Point {
  const mercatorY = Math.PI * (1 - (2 * (CORNER[1] + y)) / WORLD);
  return [((CORNER[0] + x) / WORLD) * 360 - 180, (Math.atan(Math.sinh(mercatorY)) * 180) / Math.PI];
}

type Building = {
  /** The rings of the building, in pixels from the corner of the tiles. */
  rings: Point[][];
  /** Whether to draw it on a globe too. There, the image of MapLibre GL JS jumps at the lines of a grid of 128 pixels. */
  isOnGlobe?: boolean;
};

const BUILDINGS: Record<string, Building> = {
  'walls of different lengths': {
    rings: [[[140, 150], [150, 230], [220, 250], [250, 200], [200, 140], [140, 150]]],
    isOnGlobe: true
  },
  'a hole': {
    rings: [
      [[135, 140], [135, 250], [250, 250], [250, 140], [135, 140]],
      [[160, 158], [232, 158], [232, 228], [160, 228], [160, 158]]
    ],
    isOnGlobe: true
  },
  // The tiles have two parts of it. Each part has a wall where the tile was cut, outside the tile.
  'the edge of a tile': {
    rings: [[[-150, 130], [-110, 200], [170, 190], [150, 120], [-150, 130]]]
  }
};
const VIEWS = [
  {view: 'a map', bearing: 25},
  {view: 'a map from the other side', bearing: 205},
  {view: 'a globe', bearing: 25},
  {view: 'a globe from the other side', bearing: 205}
];
const PITCH = 55;

/** The share of the ink of the first render that is different in the second one. */
function getDifference(expected: Uint8ClampedArray, actual: Uint8ClampedArray): number {
  let ink = 0;
  let difference = 0;
  for (let index = 0; index < expected.length; index++) {
    ink += 255 - expected[index];
    difference += Math.abs(expected[index] - actual[index]);
  }
  expect(ink, 'ink of the first render').toBeGreaterThan(1_000_000);
  return difference / ink;
}

describe('the image of fill-extrusion-pattern on walls', () => {
  describe.each(Object.entries(BUILDINGS))('%s', (name, {rings, isOnGlobe}) => {
    const views = VIEWS.filter(({view}) => isOnGlobe || !view.startsWith('a globe'));
    test.each(views)('$view', async ({view, bearing}) => {
      const isGlobe = view.startsWith('a globe');
      const [xs, ys] = [0, 1].map(axis => rings[0].map(point => point[axis]));
      const center = toLngLat([
        (Math.min(...xs) + Math.max(...xs)) / 2,
        (Math.min(...ys) + Math.max(...ys)) / 2
      ]);
      const scene: ReferenceScene = {id: 'extrusion-wall-pattern', style: 'ofm-liberty', center, zoom: ZOOM};
      const style: any = {
        version: 8,
        sprite: toFixtureUrl('https://sprites/quarters'),
        ...(isGlobe ? {projection: {type: 'globe'}} : {}),
        sources: {
          building: {
            type: 'geojson',
            buffer: BUFFER,
            data: {
              type: 'Feature',
              properties: {},
              geometry: {type: 'Polygon', coordinates: rings.map(ring => ring.map(toLngLat))}
            }
          }
        },
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
          {
            id: 'building',
            type: 'fill-extrusion',
            source: 'building',
            paint: {'fill-extrusion-pattern': 'quarters', 'fill-extrusion-height': 100_000}
          }
        ]
      };
      const options = {pitch: PITCH, bearing};
      const reference = await renderMapLibre(structuredClone(style), scene, options);
      expect(reference.problems).toEqual([]);
      const pixels = isGlobe
        ? await renderGlobe(style, {longitude: center[0], latitude: center[1], zoom: ZOOM, ...options})
        : (await renderBasemapLayer(style, scene, {}, options)).pixels;
      const difference = getDifference(reference.pixels, pixels);
      if (OUTPUT) {
        await writeComparison(`extrusion-wall-pattern-${name}-${view}`, [reference.pixels, pixels], {
          difference
        });
      }
      expect(difference).toBeLessThan(0.05);
    }, 120_000);
  });
});
