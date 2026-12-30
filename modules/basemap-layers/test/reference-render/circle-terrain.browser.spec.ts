// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * On a terrain, MapLibre GL JS draws a complete circle where its center is visible. Both renderers draw
 * a grid of circles on the recorded elevation of Mount Rainier, and the pixels of the circles are
 * compared. With `VITE_CIRCLE_TERRAIN_OUTPUT=1`, a comparison image and the measured values are written
 * to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_CIRCLE_TERRAIN_OUTPUT === '1';

/** Four elevation tiles of zoom 11 meet at the center: these are recorded. */
const SCENE: ReferenceScene = {
  id: 'circle-terrain-z12.6',
  style: 'ofm-positron',
  center: [-121.816, 46.8],
  zoom: 12.6
};

/** The edges of the four elevation tiles, in degrees. */
const BOUNDS = [-121.9921875, 46.6795, -121.640625, 46.9202];

const BACKGROUND = [0xd0, 0xe0, 0xf0];

/** A grid of points inside the four elevation tiles, 60 pixels from each other in the middle of the view. */
function getPoints(): any {
  const coordinates: number[][] = [];
  for (let row = -17; row <= 17; row++) {
    for (let column = -17; column <= 17; column++) {
      coordinates.push([SCENE.center[0] + column * 0.0068, SCENE.center[1] + row * 0.0046]);
    }
  }
  return {
    type: 'MultiPoint',
    coordinates: coordinates.filter(
      ([lng, lat]) => lng > BOUNDS[0] && lat > BOUNDS[1] && lng < BOUNDS[2] && lat < BOUNDS[3]
    )
  };
}

function getCircleStyle(alignment: string, exaggeration: number, layout: Record<string, unknown>): any {
  return {
    version: 8,
    sources: {
      dem: {
        type: 'raster-dem',
        tiles: [toFixtureUrl('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')],
        encoding: 'terrarium',
        tileSize: 256,
        minzoom: 11,
        maxzoom: 11,
        bounds: BOUNDS
      },
      points: {type: 'geojson', data: {type: 'Feature', properties: {key: 1}, geometry: getPoints()}}
    },
    terrain: {source: 'dem', exaggeration},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': `rgb(${BACKGROUND})`}},
      {
        id: 'circles',
        type: 'circle',
        source: 'points',
        layout,
        paint: {
          'circle-color': '#ffd34d',
          'circle-radius': 12,
          'circle-stroke-color': '#123a6b',
          'circle-stroke-width': 3,
          'circle-pitch-alignment': alignment
        }
      }
    ]
  };
}

/** The pixels that a circle covers. */
function getCircles(pixels: Uint8ClampedArray): boolean[] {
  return Array.from({length: pixels.length / 4}, (_, index) =>
    BACKGROUND.some((value, axis) => Math.abs(pixels[4 * index + axis] - value) > 60)
  );
}

/**
 * The circles are up to two pixels from their places in MapLibre GL JS, because the renderers read the
 * elevation from textures of different sizes.
 */
const REACH = 2;

/** The part of the pixels of `circles` without a pixel of `others` near them. */
function getMissingPart(circles: boolean[], others: boolean[]): number {
  const width = Math.sqrt(circles.length);
  let count = 0;
  let missing = 0;
  circles.forEach((isCircle, index) => {
    if (!isCircle) return;
    count++;
    const [column, row] = [index % width, Math.floor(index / width)];
    for (let y = Math.max(0, row - REACH); y <= Math.min(width - 1, row + REACH); y++) {
      for (let x = Math.max(0, column - REACH); x <= Math.min(width - 1, column + REACH); x++) {
        if (others[y * width + x]) return;
      }
    }
    missing++;
  });
  return missing / count;
}

/** With a key from the data, one layer draws the circles of all tiles. */
const SORT_KEY = {'circle-sort-key': ['get', 'key']};

test.each([
  // Measured: no missing pixel. With the depth of the center for all pixels of a circle: 0.31 to 0.40.
  {alignment: 'viewport', pitch: 50, bearing: 0, exaggeration: 0.3, layout: {}},
  {alignment: 'map', pitch: 50, bearing: 0, exaggeration: 0.3, layout: {}},
  {alignment: 'viewport', pitch: 60, bearing: 60, exaggeration: 0.5, layout: {}},
  {alignment: 'map', pitch: 60, bearing: 60, exaggeration: 0.5, layout: SORT_KEY},
  {alignment: 'map', pitch: 0, bearing: 0, exaggeration: 0.3, layout: {}}
])(
  'the terrain does not hide a part of a visible circle: $alignment, pitch $pitch',
  async ({alignment, pitch, bearing, exaggeration, layout}) => {
    const style = getCircleStyle(alignment, exaggeration, layout);
    // The same camera: deck.gl has the center of the view at sea level.
    const reference = await renderMapLibre(structuredClone(style), SCENE, {pitch, bearing, elevation: 0});
    // The style has no text.
    const options = {pitch, bearing, hasOneDraw: true};
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, options);
    const [expected, actual] = [reference, candidate].map(({pixels}) => getCircles(pixels));
    const measured = {
      pixels: expected.filter(Boolean).length,
      missing: getMissingPart(expected, actual),
      added: getMissingPart(actual, expected)
    };
    if (OUTPUT) {
      await writeComparison(
        `circle-terrain-${alignment}-${pitch}`,
        [reference.pixels, candidate.pixels],
        measured
      );
    }
    expect([...reference.problems, ...candidate.problems]).toEqual([]);
    expect(measured.pixels, 'pixels of circles').toBeGreaterThan(20_000);
    expect(measured.missing, 'part of the pixels that is missing').toBeLessThan(0.005);
    expect(measured.added, 'part of the pixels that MapLibre GL JS does not draw').toBeLessThan(0.005);
  },
  120_000
);
