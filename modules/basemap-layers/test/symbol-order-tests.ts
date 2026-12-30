// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';

/**
 * The tests of the draw order of symbols that overlap, for one GPU backend: by their height on the
 * screen, on a map and on a globe, also after the map has turned. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const VIEW = {longitude: 45, latitude: 30, zoom: 3};

/** Two labels that overlap, each with a halo in its color. The red one is north of the green one. */
const STYLE: any = {
  version: 8,
  sources: {
    points: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [
          {color: '#ff0000', latitude: 30.3},
          {color: '#00ff00', latitude: 29.7}
        ].map(({color, latitude}) => ({
          type: 'Feature',
          properties: {color},
          geometry: {type: 'Point', coordinates: [VIEW.longitude, latitude]}
        }))
      }
    }
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#0000ff'}},
    {
      id: 'labels',
      type: 'symbol',
      source: 'points',
      layout: {'text-field': 'HMH', 'text-size': 40, 'text-allow-overlap': true},
      paint: {
        'text-color': ['get', 'color'],
        'text-halo-color': ['get', 'color'],
        'text-halo-width': 3
      }
    }
  ]
};

/** The number of red and of green pixels. The page around the canvas is white. */
function getAreas({data}: ImageData): number[] {
  const areas = [0, 0];
  for (let i = 0; i < data.length; i += 4) {
    const [red, green, blue] = [data[i], data[i + 1], data[i + 2]];
    areas[0] += Number(red > 128 && red > green + blue);
    areas[1] += Number(green > 128 && green > red + blue);
  }
  return areas;
}

/** Registers the symbol order tests for one GPU backend. */
export function defineSymbolOrderTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);
  const createLayer = (mode: 'map' | 'globe') =>
    new BasemapLayer({id: 'basemap', mode, style: STYLE, labelPlacementInterval: 0});

  describe(`${options.deviceType} symbol order`, () => {
    test('draws the lower label on top on a globe', async () => {
      const [red, green] = getAreas(
        await render([createLayer('globe')], {
          view: new GlobeView({id: 'globe', resolution: 5}),
          viewState: VIEW
        })
      );
      expect(red).toBeGreaterThan(100);
      expect(green).toBeGreaterThan(1.2 * red);
    });

    test('draws the lower label on top on a map, also after a turn', async () => {
      const before = getAreas(
        await render([createLayer('map')], {
          view: new MapView({id: 'map'}),
          viewState: VIEW,
          inspect: deck => deck.setProps({initialViewState: {...VIEW, bearing: 180}})
        })
      );
      const after = getAreas(await render([createLayer('map')], {update: true}));
      expect(before[0]).toBeGreaterThan(100);
      expect(before[1]).toBeGreaterThan(1.2 * before[0]);
      expect(after[0]).toBeGreaterThan(1.2 * after[1]);
      // The whole label with its own halo is on top, before and after the turn.
      expect(Math.abs(after[0] - before[1]) / before[1]).toBeLessThan(0.05);
    });
  });
}
