// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The place of the images of a flat map at rest, compared with MapLibre GL JS pixel by pixel.
 *
 * The images have lines of one pixel (`fixtures/raster-pixel-grid`): `lines.png` is black and white,
 * and `steps.png` is a terrarium DEM whose lines are 100 meters high. The center of each map lies
 * between two pixels.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {FIXTURE_ROOT, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import type {ReferenceScene} from './scenes';

const OUTPUT = (import.meta as any).env?.VITE_RASTER_PIXEL_GRID_OUTPUT === '1';

const FIXTURES = `${location.origin}/${FIXTURE_ROOT}/raster-pixel-grid`;
const DEM_TILES = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

type GridCase = {
  name: string;
  type: 'raster' | 'hillshade' | 'color-relief' | 'image' | 'warped image';
  zoom: number;
  options?: RenderOptions;
  /** Paint properties of the layer of the images. */
  paint?: Record<string, unknown>;
  /** Whether each pixel is the same. */
  isSame?: boolean;
};

const CASES: GridCase[] = [
  {name: 'raster, zoom 6', type: 'raster', zoom: 6, isSame: true},
  // deck.gl projects positions with 32 bits at zooms below 12.
  {name: 'raster, zoom 11', type: 'raster', zoom: 11, isSame: true},
  {name: 'raster, zoom 14', type: 'raster', zoom: 14, isSame: true},
  {name: 'raster, bearing 90', type: 'raster', zoom: 6, options: {bearing: 90}, isSame: true},
  {name: 'raster, bearing 180', type: 'raster', zoom: 6, options: {bearing: 180}, isSame: true},
  {name: 'raster, ratio 1.5', type: 'raster', zoom: 6, options: {pixelRatio: 1.5}, isSame: true},
  {name: 'raster, ratio 2', type: 'raster', zoom: 6, options: {pixelRatio: 2}, isSame: true},
  {name: 'hillshade', type: 'hillshade', zoom: 11, isSame: true},
  {name: 'color-relief', type: 'color-relief', zoom: 6, isSame: true},
  {name: 'image', type: 'image', zoom: 6, isSame: true},
  // deck.gl draws the edges of the tiles with multisampling, and MapLibre GL JS does not.
  {name: 'raster, zoom 6.3', type: 'raster', zoom: 6.3},
  {name: 'raster, bearing 30', type: 'raster', zoom: 6, options: {bearing: 30}},
  {name: 'raster, pitch 15', type: 'raster', zoom: 6.4, options: {pitch: 15, bearing: 30}},
  // Without an anisotropic filter, the mean difference is more than 10.
  {name: 'raster, pitch 45', type: 'raster', zoom: 6.4, options: {pitch: 45, bearing: 30}},
  {
    name: 'nearest raster, pitch 45',
    type: 'raster',
    zoom: 6.4,
    options: {pitch: 45, bearing: 30},
    paint: {'raster-resampling': 'nearest'}
  },
  {name: 'warped image', type: 'warped image', zoom: 6}
];

/** The mean difference of the cases whose pixels are not the same. Without the grid, it is 9 to 34. */
const MEAN_TOLERANCE = 1;

/** The longitude and the latitude of a place, in pixels from the top left corner of the world. */
function toLngLat([x, y]: number[], zoom: number): [number, number] {
  const worldSize = 512 * 2 ** zoom;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / worldSize)));
  return [(x / worldSize) * 360 - 180, (latitude * 180) / Math.PI];
}

/** The center of a map, between two pixels. The recorded DEM tiles meet at tile 11/331/722. */
function getCenter({type, zoom}: GridCase): [number, number] {
  const worldSize = 512 * 2 ** zoom;
  const place =
    type === 'hillshade'
      ? [331 * 512, 722 * 512]
      : [0.528, 0.341].map(share => Math.round(share * worldSize));
  return [place[0] + 0.3, place[1] - 0.4];
}

function getSource(gridCase: GridCase): object {
  const {type, zoom} = gridCase;
  if (type === 'raster') {
    return {type: 'raster', tiles: [`${FIXTURES}/lines.png`], tileSize: 256};
  }
  if (type === 'hillshade' || type === 'color-relief') {
    const tiles = type === 'hillshade' ? toFixtureUrl(DEM_TILES) : `${FIXTURES}/steps.png`;
    return {type: 'raster-dem', encoding: 'terrarium', tiles: [tiles], tileSize: 256, maxzoom: 11};
  }
  const [left, top] = getCenter(gridCase).map(value => Math.round(value) - 100);
  const corners = [
    [left, top],
    [left + 256, top],
    type === 'image' ? [left + 256, top + 256] : [left + 290, top + 270],
    [left, top + 256]
  ];
  return {
    type: 'image',
    url: `${FIXTURES}/lines.png`,
    coordinates: corners.map(corner => toLngLat(corner, zoom))
  };
}

function getStyle(gridCase: GridCase): any {
  const {type, paint = {}} = gridCase;
  const ramp = ['interpolate', ['linear'], ['elevation'], 0, '#ffffff', 100, '#000000'];
  return {
    version: 8,
    sources: {images: getSource(gridCase)},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#4080c0'}},
      {
        id: 'images',
        type: type.endsWith('image') ? 'raster' : type,
        source: 'images',
        paint: type === 'color-relief' ? {'color-relief-color': ramp} : paint
      }
    ]
  };
}

/** The mean and the largest difference of a color channel, 0 to 255. */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let sum = 0;
  let largest = 0;
  for (let at = 0; at < reference.length; at += 4) {
    const difference = Math.max(
      ...[0, 1, 2].map(channel => Math.abs(reference[at + channel] - candidate[at + channel]))
    );
    sum += difference;
    largest = Math.max(largest, difference);
  }
  return {mean: sum / (reference.length / 4), largest};
}

describe('images on the pixel grid', () => {
  test.each(CASES)('$name', async gridCase => {
    const {name, zoom, options, isSame} = gridCase;
    const style = getStyle(gridCase);
    const center = toLngLat(getCenter(gridCase), zoom);
    const scene: ReferenceScene = {id: name, style: 'ofm-liberty', center, zoom};
    const reference = await renderMapLibre(structuredClone(style), scene, options);
    const candidate = await renderBasemapLayer(structuredClone(style), scene, {}, options);
    const measured = compare(reference.pixels, candidate.pixels);
    if (OUTPUT && !options?.pixelRatio) {
      const renders = [reference.pixels, candidate.pixels];
      await writeComparison(`raster-pixel-grid-${name}`, renders, measured);
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    // The lines are there.
    const colors = new Set(reference.pixels.filter((_, at) => at % 4 === 0));
    expect(colors.size).toBeGreaterThan(1);
    if (isSame) {
      expect(measured.largest, JSON.stringify(measured)).toBeLessThanOrEqual(1);
    } else {
      expect(measured.mean, JSON.stringify(measured)).toBeLessThanOrEqual(MEAN_TOLERANCE);
    }
  });
});
