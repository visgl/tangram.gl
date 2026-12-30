// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/** The height of the terrain, in meters. */
const HEIGHT = 3000;

const polygon = (west: number, south: number, east: number, north: number) => ({
  type: 'Polygon',
  coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]]
});

/** The style layers of the test, each with its own source, in different parts of the view. */
const STYLE_LAYERS: Record<string, {data: object; layer: Record<string, unknown>}> = {
  fill: {
    data: polygon(-0.08, 0.02, -0.04, 0.06),
    layer: {type: 'fill', paint: {'fill-color': 'rgb(200, 40, 40)'}}
  },
  line: {
    data: {type: 'LineString', coordinates: [[-0.08, -0.03], [-0.03, -0.05]]},
    layer: {type: 'line', paint: {'line-color': 'rgb(40, 200, 40)', 'line-width': 6}}
  },
  circle: {
    data: {type: 'Point', coordinates: [0.05, 0.04]},
    layer: {type: 'circle', paint: {'circle-color': 'rgb(240, 240, 40)', 'circle-radius': 8}}
  },
  heatmap: {
    data: {type: 'Point', coordinates: [0.05, -0.03]},
    layer: {
      type: 'heatmap',
      paint: {
        'heatmap-radius': 20,
        'heatmap-intensity': 3,
        'heatmap-color': ['step', ['heatmap-density'], 'rgba(0, 0, 0, 0)', 0.5, 'rgb(40, 40, 240)']
      }
    }
  },
  label: {
    data: {type: 'Point', coordinates: [-0.01, 0.01]},
    layer: {
      type: 'symbol',
      layout: {'text-field': 'MM', 'text-size': 20},
      paint: {'text-color': 'rgb(240, 40, 240)'}
    }
  }
};

const STYLE = {
  version: 8,
  sources: {
    dem: {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 10
    },
    ...Object.fromEntries(
      Object.entries(STYLE_LAYERS).map(([id, {data}]) => [id, {type: 'geojson', data}])
    )
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': 'rgb(32, 64, 96)'}},
    ...Object.entries(STYLE_LAYERS).map(([id, {layer}]) => ({id, source: id, ...layer}))
  ]
};
const TERRAIN_STYLE = {...STYLE, terrain: {source: 'dem'}};
// Few pixels: a pixel is a square of the mesh, and a software renderer draws each mesh in each frame.
const loadOptions = {fetch: () => createTerrariumTile(8, () => HEIGHT)};

/** The map of `STYLE`, on a terrain with one height or without a terrain. */
function createBasemap(terrain: boolean) {
  return new BasemapLayer({
    id: 'basemap',
    loadOptions,
    fontFamily: 'sans-serif',
    labelFadeDuration: 0,
    style: terrain ? TERRAIN_STYLE : STYLE
  } as any);
}

/** The number of pixels with a color channel that differs by more than 2 of 255. */
function countDifferentPixels(actual: ImageData, expected: ImageData): number {
  let count = 0;
  for (let index = 0; index < actual.data.length; index += 4) {
    const isDifferent = [0, 1, 2].some(
      channel => Math.abs(actual.data[index + channel] - expected.data[index + channel]) > 2
    );
    if (isDifferent) count++;
  }
  return count;
}

/** Registers the tests of a style that gets and loses its `terrain`, for one GPU backend. */
export function defineTerrainChangeTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const viewState = {longitude: 0, latitude: 0, zoom: 9, pitch: 50, bearing: 0};
  const VIEWS: [string, MapView | GlobeView][] = [
    ['map', new MapView({id: 'terrain-change-map'})],
    ['globe', new GlobeView({id: 'terrain-change-globe'})]
  ];

  describe(`${deviceType}: a style that gets and loses its terrain`, () => {
    test.each(VIEWS)('draws as a new map each time on a %s', async (_mode, view) => {
      const flat = await render([createBasemap(false)], {view, viewState});
      const onTerrain = await render([createBasemap(true)], {view, viewState});
      const changed = countDifferentPixels(flat, onTerrain);
      expect(changed, 'pixels that the terrain changes').toBeGreaterThan(200);
      // The Deck of the last frame lives on: its map loses the terrain, and gets it again.
      const lost = await render([createBasemap(false)], {update: true});
      expect.soft(countDifferentPixels(lost, flat), 'different pixels without the terrain').toBe(0);
      const again = await render([createBasemap(true)], {update: true});
      const different = countDifferentPixels(again, onTerrain);
      expect.soft(different, 'different pixels on the terrain again').toBe(0);
    });
  });
}
