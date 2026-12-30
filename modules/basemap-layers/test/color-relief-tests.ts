// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/** The center of one tile, which fills the view. */
const CENTER = 180 / 2 ** 10;

const STYLE = {
  version: 8,
  state: {low: {default: '#ff0000'}},
  sources: {
    dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256}
  },
  layers: [
    {
      id: 'relief',
      type: 'color-relief',
      source: 'dem',
      paint: {
        'color-relief-color': [
          'interpolate', ['linear'], ['elevation'], 0, ['global-state', 'low'], 1000, '#ffffff'
        ]
      }
    }
  ]
};

/** A color relief over a flat DEM at an elevation of 0, with the color `low` of the global state. */
function createBasemap(loadOptions: object, globalState?: Record<string, unknown>): BasemapLayer {
  return new BasemapLayer({id: 'relief-basemap', loadOptions, globalState, style: STYLE} as any);
}

/** Registers the tests of `color-relief` layers that read the global state for one GPU backend. */
export function defineColorReliefTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: color-relief`, () => {
    test.each([
      ['map', new MapView({id: 'relief-map'})],
      ['globe', new GlobeView({id: 'relief-globe', resolution: 1})]
    ])('its colors change with the global state: %s', async (_mode, view) => {
      const requests: string[] = [];
      const loadOptions = {
        fetch: (url: string) => {
          requests.push(url);
          return createTerrariumTile(16, () => 0);
        }
      };
      const viewState = {longitude: CENTER, latitude: CENTER, zoom: 9};
      const defaults = await render([createBasemap(loadOptions)], {view, viewState});
      expectColor(pixel(defaults, 64, 64), [255, 0, 0]);
      const changed = await render([createBasemap(loadOptions, {low: '#0000ff'})], {update: true});
      expectColor(pixel(changed, 64, 64), [0, 0, 255]);
      expect(new Set(requests).size, 'no tile loads again').toBe(requests.length);
    });
  });
}
