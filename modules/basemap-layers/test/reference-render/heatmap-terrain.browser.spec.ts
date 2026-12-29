// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * On a terrain, each kernel of a `heatmap` layer is flat, at the height of the surface at its point,
 * as in MapLibre GL JS. Both renderers draw clusters of points on the recorded elevation of Mount
 * Rainier, and every pixel is compared. As a control, the same heatmap without the terrain differs.
 * With `VITE_HEATMAP_TERRAIN_OUTPUT=1`, a comparison image and the measured values are written to
 * `__output__/`.
 *
 * MapLibre GL JS colors the density of each tile separately on a terrain, so each cluster is inside
 * one tile.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_HEATMAP_TERRAIN_OUTPUT === '1';

/** Four elevation tiles of zoom 11 meet at the center, and so do four tiles of zoom 12. */
const SCENE: ReferenceScene = {
  id: 'heatmap-terrain-z12.5',
  style: 'ofm-positron',
  center: [-121.816, 46.8],
  zoom: 12.5
};
const PITCH = 50;

/** The size of a tile of zoom 12, in degrees of longitude. */
const TILE_SIZE = 360 / 2 ** 12;

/** Rings of points around the center of each of the four tiles. */
function getPoints(): any {
  const features = [];
  for (const [east, north] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    for (let index = 0; index < 24; index++) {
      const angle = index * 2.4;
      const radius = (0.25 * TILE_SIZE * index) / 24;
      features.push({
        type: 'Feature',
        properties: {},
        geometry: {
          type: 'Point',
          coordinates: [
            SCENE.center[0] + east * TILE_SIZE * 0.35 + radius * Math.cos(angle),
            SCENE.center[1] + (north * TILE_SIZE * 0.35 + radius * Math.sin(angle)) * 0.68
          ]
        }
      });
    }
  }
  return {type: 'FeatureCollection', features};
}

function getHeatmapStyle(): any {
  return {
    version: 8,
    sources: {
      dem: {
        type: 'raster-dem',
        tiles: [toFixtureUrl('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')],
        encoding: 'terrarium',
        tileSize: 256,
        minzoom: 11,
        maxzoom: 11
      },
      points: {type: 'geojson', data: getPoints()}
    },
    terrain: {source: 'dem', exaggeration: 0.3},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#1d2733'}},
      {
        id: 'heatmap',
        type: 'heatmap',
        source: 'points',
        paint: {'heatmap-radius': 24, 'heatmap-intensity': 0.6}
      }
    ]
  };
}

/**
 * How much a pixel must differ, as the sum of its RGB differences. Each kernel is within half a
 * pixel of its place in MapLibre GL JS, because the renderers read the elevation from textures of
 * different sizes: that changes a pixel by less.
 */
const PIXEL_TOLERANCE = 90;

function getDifference(a: ArrayLike<number>, b: ArrayLike<number>, index: number, start: number) {
  return [0, 1, 2].reduce((sum, axis) => sum + Math.abs(a[index + axis] - b[start + axis]), 0);
}

/** The number of pixels with the color of the background, with a color of the heatmap, and with none. */
function countPixels(pixels: Uint8ClampedArray) {
  const count = {background: 0, heatmap: 0, empty: 0};
  for (let index = 0; index < pixels.length; index += 4) {
    if (getDifference(pixels, [0x1d, 0x27, 0x33], index, 0) <= 30) count.background++;
    else if (getDifference(pixels, [255, 255, 255], index, 0) <= 30) count.empty++;
    else count.heatmap++;
  }
  return count;
}

/** The number of pixels that differ, as a share of those with a color of MapLibre GL JS's heatmap. */
function getDifferentShare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray): number {
  let different = 0;
  for (let index = 0; index < reference.length; index += 4) {
    if (getDifference(reference, candidate, index, index) > PIXEL_TOLERANCE) different++;
  }
  return different / countPixels(reference).heatmap;
}

test('a heatmap on a terrain draws as in MapLibre GL JS', async () => {
  const style = getHeatmapStyle();
  // The same camera: deck.gl has the center of the view at sea level.
  const reference = await renderMapLibre(structuredClone(style), SCENE, {pitch: PITCH, elevation: 0});
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, {pitch: PITCH});
  const {terrain: _, ...flatStyle} = style;
  const flat = await renderBasemapLayer(flatStyle, SCENE, {}, {pitch: PITCH});
  const measured = {
    pixels: [reference, candidate, flat].map(({pixels}) => countPixels(pixels)),
    terrain: getDifferentShare(reference.pixels, candidate.pixels),
    flat: getDifferentShare(reference.pixels, flat.pixels)
  };
  if (OUTPUT) {
    await writeComparison(
      'heatmap-terrain',
      [reference.pixels, candidate.pixels, flat.pixels],
      measured
    );
  }
  for (const {problems} of [reference, candidate, flat]) {
    expect(problems).toEqual([]);
  }
  // Each picture, also the one without the terrain, has the background and a heatmap.
  for (const {background, heatmap, empty} of measured.pixels) {
    expect(background, 'pixels of the background').toBeGreaterThan(100_000);
    expect(heatmap, 'pixels of the heatmap').toBeGreaterThan(20_000);
    expect(empty, 'pixels without the map').toBe(0);
  }
  // Measured: 0.002, and 1.13 without the terrain, where the kernels draw at other places.
  expect(measured.terrain, 'different pixels').toBeLessThan(0.02);
  expect(measured.flat, 'different pixels without the terrain').toBeGreaterThan(0.5);
}, 120_000);
