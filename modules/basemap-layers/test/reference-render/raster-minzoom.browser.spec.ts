// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * A `raster` source with a `minzoom` draws from the zoom at which MapLibre GL JS draws it. The
 * `minzoom` is a zoom of tiles. The zoom of the map can be less: with tiles of 256 pixels, a map at
 * zoom 5 draws the tiles of zoom 6.
 *
 * Each case draws the recorded tiles of zoom 6 of a shaded relief of the Alps with both renderers,
 * and compares every pixel.
 */

import {describe, expect, test} from 'vitest';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const TILES = 'https://tiles.openfreemap.org/natural_earth/ne2sr/{z}/{x}/{y}.png';
/** The zoom of the recorded tiles, and the `minzoom` of the source. */
const TILE_ZOOM = 6;
/** The middle of tile 6/33/22. */
const CENTER: [number, number] = [8.4375, 47.040182];
/** Inside of the nine recorded tiles, 6/32/21 to 6/34/23. No other tile loads. */
const BOUNDS = [0.1, 41.1, 16.8, 52.4];

const BACKGROUND_COLOR = [255, 0, 255];

/**
 * The most the mean pixel may differ from that of MapLibre at the same place, per channel, in 0-255.
 * It is 4.4 at most: MapLibre moves the tiles of a map by up to half a pixel, for example. Without
 * the tiles, it is 150.
 */
const MEAN_TOLERANCE = 6;

type MinzoomCase = {
  surface: 'map' | 'globe';
  tileSize: number;
  /** The zoom of the view. */
  zoom: number;
  isDrawn: boolean;
  /** The `minzoom` of the layer. */
  layerMinzoom?: number;
};

const CASES: MinzoomCase[] = [
  {surface: 'map', tileSize: 256, zoom: 4.4, isDrawn: false},
  {surface: 'map', tileSize: 256, zoom: 4.6, isDrawn: true},
  {surface: 'map', tileSize: 512, zoom: 5.4, isDrawn: false},
  {surface: 'map', tileSize: 512, zoom: 5.6, isDrawn: true},
  // The zoom of the view is more than the `minzoom`, but the zoom of the tiles is less.
  {surface: 'map', tileSize: 1024, zoom: 6.4, isDrawn: false},
  {surface: 'map', tileSize: 1024, zoom: 6.6, isDrawn: true},
  {surface: 'map', tileSize: 256, zoom: 4.6, layerMinzoom: 4.7, isDrawn: false},
  {surface: 'map', tileSize: 256, zoom: 4.6, layerMinzoom: 4.5, isDrawn: true},
  {surface: 'globe', tileSize: 256, zoom: 4.4, isDrawn: false},
  {surface: 'globe', tileSize: 256, zoom: 4.6, isDrawn: true}
];

function getStyle({surface, tileSize, layerMinzoom}: MinzoomCase): any {
  return {
    version: 8,
    ...(surface === 'globe' ? {projection: {type: 'globe'}} : {}),
    sources: {
      relief: {
        type: 'raster',
        tiles: [toFixtureUrl(TILES)],
        tileSize,
        bounds: BOUNDS,
        minzoom: TILE_ZOOM,
        maxzoom: TILE_ZOOM
      }
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {'background-color': `rgb(${BACKGROUND_COLOR})`}
      },
      {
        id: 'relief',
        type: 'raster',
        source: 'relief',
        ...(layerMinzoom === undefined ? {} : {minzoom: layerMinzoom}),
        paint: {'raster-fade-duration': 0}
      }
    ]
  };
}

/** The share of the pixels that have the color of the background. */
function getBackgroundShare(pixels: Uint8ClampedArray): number {
  let count = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    count += BACKGROUND_COLOR.every((value, channel) => pixels[at + channel] === value) ? 1 : 0;
  }
  return (4 * count) / pixels.length;
}

/** The mean of the differences of all channels, 0 to 255. */
function getMeanDifference(pixels: Uint8ClampedArray, expected: Uint8ClampedArray): number {
  expect(pixels.length).toBe(expected.length);
  const sum = pixels.reduce((total, value, at) => total + Math.abs(value - expected[at]), 0);
  return sum / (0.75 * pixels.length);
}

describe('the minzoom of a raster source', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)(
    'a $surface at zoom $zoom, tiles of $tileSize pixels, layer minzoom $layerMinzoom: draws $isDrawn',
    async minzoomCase => {
      const {surface, zoom, isDrawn} = minzoomCase;
      const style = getStyle(minzoomCase);
      const scene: ReferenceScene = {id: 'raster-minzoom', style: 'ofm-liberty', center: CENTER, zoom};
      const [longitude, latitude] = CENTER;
      const reference = await renderMapLibre(structuredClone(style), scene);
      const pixels =
        surface === 'globe'
          ? await renderGlobe(style, {longitude, latitude, zoom})
          : (await renderBasemapLayer(style, scene)).pixels;

      expect(reference.problems).toEqual([]);
      // Some pixels between two tiles of a globe can have the color of the background.
      const share = isDrawn ? 0 : 1;
      expect(getBackgroundShare(reference.pixels), 'MapLibre GL JS').toBeCloseTo(share, 3);
      expect(getBackgroundShare(pixels), 'BasemapLayer').toBeCloseTo(share, 3);
      expect(getMeanDifference(pixels, reference.pixels)).toBeLessThan(MEAN_TOLERANCE);
    },
    // Three renders, which are slow on a computer without a GPU.
    300_000
  );
});
