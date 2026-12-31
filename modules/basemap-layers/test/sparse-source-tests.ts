// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  MapView,
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';
import {encodeBoxTile} from './fixtures/mvt-test-tile';

/**
 * The pictures of a `sparse` vector source, for one GPU backend. The browser suite of this module runs
 * the tests on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * The server has tile 0/0/0 only. The missing tiles of the view are cut from it, so the picture is that
 * of a `geojson` source with the same polygon.
 */

/** Four tiles of zoom 5 meet at the center. The east edge of the box is in the view, on a whole unit of
 * tile 0/0/0. */
const CENTER = [11.25, 48.9225];
const BOX: [number, number, number, number] = [0, 35, 11.77734375, 55];
const [WEST, SOUTH, EAST, NORTH] = BOX;
const GEOJSON = {
  type: 'geojson',
  data: {
    type: 'Feature',
    properties: {layerName: 'shapes'},
    geometry: {
      type: 'Polygon',
      coordinates: [[[WEST, SOUTH], [EAST, SOUTH], [EAST, NORTH], [WEST, NORTH], [WEST, SOUTH]]]
    }
  }
};
const VECTOR = {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.pbf'], maxzoom: 5};

const STYLE = {
  version: 8,
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {
      id: 'box',
      type: 'fill',
      source: 'shapes',
      'source-layer': 'shapes',
      paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4}
    },
    {
      id: 'edge',
      type: 'line',
      source: 'shapes',
      'source-layer': 'shapes',
      paint: {'line-color': '#0000ff', 'line-width': 6}
    }
  ]
};

const VIEW_STATE = {longitude: CENTER[0], latitude: CENTER[1], zoom: 5};
const VIEWS: [string, {view: any; viewState: Record<string, unknown>}][] = [
  ['a map', {view: new MapView({id: 'view'}), viewState: VIEW_STATE}],
  ['a globe', {view: new GlobeView({id: 'view', resolution: 36}), viewState: VIEW_STATE}],
  [
    'a projected view',
    {
      view: new CustomProjectionView({id: 'view', crs: 'EPSG:32632'}),
      // The tiles of zoom 5, as in the other views.
      viewState: {center: [...CENTER, 0], zoom: 6}
    }
  ]
];

/** Defines the tests for one GPU backend. */
export function defineSparseSourceTests(options: BackendPaintTestOptions): void {
  describe(`sparse vector sources, ${options.deviceType}`, () => {
    const render = createBackendRenderer(options);

    test.each(VIEWS)('the missing tiles of %s draw the part of their ancestor', async (_, view) => {
      let picked: any;
      const draw = async (source: object, worker?: false) => {
        const requests: string[] = [];
        const fetchTile = async (url: string) => {
          requests.push(url.replace('https://tiles.test/', ''));
          return url.endsWith('/0/0/0.pbf')
            ? new Response(encodeBoxTile(BOX).slice().buffer)
            : new Response('', {status: 404});
        };
        const layer = new BasemapLayer({
          id: 'basemap',
          style: {...STYLE, sources: {shapes: source}} as any,
          pickable: true,
          onError: () => {},
          loadOptions: {fetch: fetchTile, ...(worker === false ? {core: {worker}} : {})}
        } as any);
        const image = await render([layer], {
          ...view,
          inspect: async deck => {
            picked = await deck.pickObjectAsync({x: SIZE / 4, y: SIZE / 2});
          }
        });
        return {image, requests};
      };

      const missing = await draw(VECTOR);
      const reference = await draw(GEOJSON);
      const mainThread = await draw({...VECTOR, sparse: true}, false);
      const sparse = await draw({...VECTOR, sparse: true});
      expect(picked.object).toMatchObject({id: 1, properties: {layerName: 'shapes'}});
      expect(new Set(sparse.requests).size).toBe(sparse.requests.length);
      expect(sparse.requests).toEqual(expect.arrayContaining(['5/16/10.pbf', '5/16/11.pbf', '5/17/10.pbf', '5/17/11.pbf']));
      expect(sparse.requests.filter(url => url === '0/0/0.pbf')).toHaveLength(1);
      expect(missing.requests).not.toContain('0/0/0.pbf');

      // Not on the edge of a tile, where a globe can show the antialiasing of a fill.
      expectColor(pixel(sparse.image, SIZE / 4, SIZE / 4), [255, 153, 153]);
      expect(pixel(missing.image, SIZE / 4, SIZE / 4)).not.toEqual(pixel(sparse.image, SIZE / 4, SIZE / 4));
      let blue = 0;
      let different = 0;
      for (let i = 0; i < reference.image.data.length; i += 4) {
        const [r, g, b] = reference.image.data.subarray(i, i + 3);
        blue += Number(b > 200 && r < 60);
        const channels = [r, g, b].map((value, channel) =>
          Math.abs(value - sparse.image.data[i + channel])
        );
        different += Number(Math.max(...channels) > 32);
      }
      expect(blue).toBeGreaterThan(300);
      expect(different, 'the pixels that differ').toBeLessThanOrEqual(SIZE / 4);
      expect(mainThread.image.data).toEqual(sparse.image.data);
    });
  });
}
