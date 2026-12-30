// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer, pixel, SIZE} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of the tiles that a globe view shows and deck.gl leaves out, for one GPU backend. The browser suite
 * of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** deck.gl selects no tile for this view. */
const EMPTY_VIEW = {longitude: 32.47, latitude: -7.37, zoom: 9.75, pitch: 41, bearing: 6};

const WORLD = [[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]];

const FILL = {id: 'world', type: 'fill', source: 'world', paint: {'fill-color': '#ff0000'}};
const IMAGE = {id: 'image', type: 'raster', source: 'image', paint: {'raster-fade-duration': 0}};

/** Registers the tests of the tiles of a globe for one GPU backend. */
export function defineGlobeTilesTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);
  const view = new GlobeView({id: 'globe', resolution: 10});

  /** A red image for the tiles of a raster source, and a flat DEM for a terrain. */
  async function fetchTile(url: string): Promise<Response> {
    if (url.includes('dem.test')) return createTerrariumTile();
    const canvas = new OffscreenCanvas(16, 16);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#ff0000';
    context.fillRect(0, 0, 16, 16);
    return new Response(await canvas.convertToBlob());
  }

  /** The number of the pixels of a view that do not have the color of the tiles. */
  async function countHolePixels(viewState: Record<string, unknown>, style: object): Promise<number> {
    const basemap = new BasemapLayer({
      id: 'basemap',
      mode: 'globe',
      loadOptions: {fetch: fetchTile},
      style: {
        version: 8,
        sources: {
          world: {type: 'geojson', data: {type: 'Polygon', coordinates: [WORLD]}},
          image: {type: 'raster', tiles: ['https://image.test/{z}/{x}/{y}.png'], tileSize: 256},
          dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium'}
        },
        ...style
      }
    } as any);
    const image = await render([basemap], {view, viewState});
    const pixels = Array.from({length: SIZE ** 2}, (_, index) => pixel(image, index % SIZE, Math.floor(index / SIZE)));
    return pixels.filter(([red, green, blue]) => red < 252 || green > 3 || blue > 3).length;
  }

  describe.each([
    ['without a tile of deck.gl', EMPTY_VIEW],
    ['without the tiles of its lower half', {longitude: 0, latitude: 45, zoom: 11.99, pitch: 60, bearing: 90}],
    ['without the tiles at its top', {longitude: 30, latitude: 65, zoom: 3}]
  ])(`${options.deviceType}: a globe view %s`, (_name, viewState) => {
    test.each([
      ['a fill', FILL],
      ['a tile image', IMAGE]
    ])('%s covers each pixel', async (_case, layer) => {
      expect(await countHolePixels(viewState, {layers: [layer]})).toBe(0);
    });
  });

  test(`${options.deviceType}: a terrain covers each pixel of a globe view without a tile of deck.gl`, async () => {
    expect(await countHolePixels(EMPTY_VIEW, {layers: [FILL], terrain: {source: 'dem'}})).toBe(0);
  });
}
