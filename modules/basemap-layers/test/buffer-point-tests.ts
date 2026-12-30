// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView,
  type View
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/index';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {toFixtureUrl} from './reference-render/fixtures';

/**
 * The tests of the symbols of points near the edges of tiles, for one GPU backend. The browser suite
 * of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

type PointView = {
  name: string;
  view: View;
  viewState: Record<string, unknown>;
  /** The longitude and latitude where four tiles meet. */
  corner: number[];
  /** The longitude and latitude that are 50 pixels. */
  reach: number[];
};

const VIEWS: PointView[] = [
  {
    name: 'map',
    view: new MapView({id: 'buffer-points-map'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    corner: [0, 0],
    reach: [1.1, 1.1]
  },
  {
    name: 'globe',
    view: new GlobeView({id: 'buffer-points-globe'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    corner: [0, 0],
    reach: [1.1, 1.1]
  },
  {
    name: 'projected view',
    view: new CustomProjectionView({id: 'buffer-points-projected', crs: 'EPSG:32632'}),
    viewState: {center: [0, 40.97989806962013, 0], zoom: 5},
    // Tiles of zoom 3 and of all higher zooms meet there.
    corner: [0, 40.97989806962013],
    reach: [1.46, 1.1]
  }
];

/** The places of the points, in units of `reach` from the corner. */
const PLACES = {
  'on a corner': [0, 0],
  'on an edge at a longitude': [0, 1],
  'on an edge at a latitude': [-1, 0],
  'in the buffers of three tiles': [0.5, -0.5]
};

const TEXT_SIZE = 16;
/** The distance of the middle of a text from its point, in pixels. */
const TEXT_DISTANCE = 18;

const LAYERS = [
  {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
  {
    // Each icon is half white. Two icons at one place are three quarters white.
    id: 'icons',
    type: 'symbol',
    source: 'points',
    layout: {'icon-image': 'disc', 'icon-size': 0.5, 'icon-allow-overlap': true},
    paint: {'icon-color': '#ffffff', 'icon-opacity': 0.5}
  },
  {
    // A text is to the right of its point. A second text of the point has space to the left.
    id: 'texts',
    type: 'symbol',
    source: 'points',
    layout: {
      'text-field': 'H',
      'text-font': ['Noto Sans Bold'],
      'text-size': TEXT_SIZE,
      'text-variable-anchor': ['left', 'right'],
      'text-radial-offset': (TEXT_DISTANCE - TEXT_SIZE / 3) / TEXT_SIZE
    },
    paint: {'text-color': '#ffffff'}
  }
];

/** Registers the tests of the symbols of points near the edges of tiles for one GPU backend. */
export function defineBufferPointTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: symbols near the edges of tiles`, () => {
    test.each(VIEWS)('each point has one icon and one text in a $name', async pointView => {
      const {view, viewState, corner, reach} = pointView;
      const points = Object.entries(PLACES).map(([name, place]) => ({
        name,
        position: place.map((distance, axis) => corner[axis] + distance * reach[axis])
      }));
      const basemap = new BasemapLayer({
        id: 'basemap',
        fontFamily: 'sans-serif',
        style: {
          version: 8,
          sprite: toFixtureUrl('https://sprites/sdf-disc'),
          sources: {
            points: {type: 'geojson', data: {type: 'MultiPoint', coordinates: points.map(({position}) => position)}}
          },
          layers: LAYERS
        }
      } as any);
      const image = await render([basemap], {view, viewState});

      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      /** The brightest pixel in the square around a place, `distance` pixels to the right of a point. */
      const getBrightness = (position: number[], distance: number, reachOfSquare: number) => {
        const [x, y] = viewport.project(position);
        let brightest = 0;
        for (let dy = -reachOfSquare; dy <= reachOfSquare; dy++) {
          for (let dx = -reachOfSquare; dx <= reachOfSquare; dx++) {
            const column = Math.floor(x + distance + dx);
            const row = Math.floor(y + dy);
            if (column >= 0 && column < SIZE && row >= 0 && row < SIZE) {
              brightest = Math.max(brightest, pixel(image, column, row)[0]);
            }
          }
        }
        return brightest;
      };
      const actual = points.map(({name, position}) => ({
        name,
        icon: getBrightness(position, 0, 3),
        text: getBrightness(position, TEXT_DISTANCE, 6) > 200,
        // A small square: with some fonts, the text of the next point is near.
        secondText: getBrightness(position, -TEXT_DISTANCE, 3) > 60
      }));
      expect(actual).toEqual(
        points.map(({name}) => ({name, icon: 128, text: true, secondText: false}))
      );
    });
  });
}
