// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  createImage,
  pixel,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of flat layers after a `fill-extrusion` layer, for one GPU backend. The browser suite of
 * this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * As in MapLibre GL JS, these layers draw over the buildings: a building hides no part of them. The
 * comparisons in `reference-render/layers-after-buildings.browser.spec.ts` have more layer types.
 */

/** The views. Above zoom 12, deck.gl draws a globe as a map. */
const VIEWS = {
  map: {view: new MapView({id: 'map'}), pitch: 60, zoom: 16, longitude: 0.002, latitude: 0.002},
  globe: {view: new GlobeView({id: 'globe'}), pitch: 0, zoom: 4, longitude: 11, latitude: 11}
};

const FLAT_LAYERS = [
  {id: 'fill', type: 'fill', source: 'fill', paint: {'fill-color': '#ff0000', 'fill-antialias': false}},
  {id: 'line', type: 'line', source: 'line', paint: {'line-color': '#0000ff', 'line-width': 14}},
  {id: 'circle', type: 'circle', source: 'circle', paint: {'circle-color': '#00ff00', 'circle-radius': 8}},
  {id: 'image', type: 'raster', source: 'image', paint: {'raster-fade-duration': 0}}
];
/** The color of each flat layer, and the north of its middle: they cross the building side by side. */
const BANDS = {
  fill: {color: [255, 0, 0], north: -30},
  line: {color: [0, 0, 255], north: -10},
  circle: {color: [0, 255, 0], north: 10},
  image: {color: [255, 255, 0], north: 30}
};
/** The places on each flat layer: beside the building in the west and in the east, and two in it. */
const EASTS = [-45, -15, 15, 45];

type Place = (east: number, north: number) => number[];

/** The sources and the building. `at` gives a place by its distance from the center of the view in pixels. */
function getScene(at: Place, metersPerPixel: number) {
  const feature = (name: string, type: string, coordinates: unknown) => ({
    type: 'geojson',
    data: {type: 'Feature', properties: {name}, geometry: {type, coordinates}}
  });
  const box = (name: string, west: number, south: number, east: number, north: number) =>
    feature(name, 'Polygon', [
      [at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)]
    ]);
  return {
    sources: {
      building: box('building', -25, -40, 25, 40),
      fill: box('fill', -55, -38, 55, -22),
      line: feature('line', 'LineString', [at(-55, -10), at(55, -10)]),
      circle: feature('circle', 'MultiPoint', EASTS.map(east => at(east, 10))),
      image: {
        type: 'image',
        url: createImage([[255, 255, 0]]).toDataURL(),
        coordinates: [at(-55, 38), at(55, 38), at(55, 22), at(-55, 22)]
      }
    },
    building: {
      id: 'building',
      type: 'fill-extrusion',
      source: 'building',
      paint: {'fill-extrusion-color': '#808080', 'fill-extrusion-height': 25 * metersPerPixel}
    }
  };
}

/** Registers the tests of flat layers after buildings for one GPU backend. */
export function defineLayersAfterBuildingsTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: flat layers after a fill-extrusion layer`, () => {
    test.each(['map', 'globe'] as const)('draw over its buildings, on a %s', async mode => {
      const {view, ...viewState} = VIEWS[mode];
      const pixels = 512 * 2 ** viewState.zoom;
      const at: Place = (east, north) => [
        viewState.longitude + (east * 360) / pixels,
        viewState.latitude + (north * 360) / pixels
      ];
      const {sources, building} = getScene(at, 40075016.68 / pixels);
      const basemap = new BasemapLayer({
        id: 'basemap',
        mode,
        pickable: true,
        style: {
          version: 8,
          sources,
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
            building,
            ...FLAT_LAYERS
          ]
        }
      } as any);
      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      const getPixel = (east: number, north: number) =>
        viewport.project(at(east, north)).map(Math.floor) as [number, number];

      const image = await render([basemap], {
        view,
        viewState,
        inspect: async deck => {
          // A pick finds the layer that shows, not the building below it. The pipelines of a pick need 4 s
          // in the software renderer of WebGPU, and have the same parameters there.
          if (mode === 'map' && deviceType === 'webgl') {
            const [x, y] = getPixel(0, BANDS.fill.north);
            const info = await deck.pickObjectAsync({x, y});
            expect(info?.object?.properties).toMatchObject({name: 'fill'});
          }
        }
      });

      for (const [name, {color, north}] of Object.entries(BANDS)) {
        const colors = EASTS.map(east => pixel(image, ...getPixel(east, north)));
        expect(colors, name).toEqual(EASTS.map(() => color));
      }
      // The building shows between the flat layers.
      expect(pixel(image, ...getPixel(0, 0)), 'building').not.toEqual([255, 255, 255]);
    });
  });
}
