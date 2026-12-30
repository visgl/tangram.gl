// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  type Layer,
  MapView
} from '@deck.gl/core';
import {encode} from '@loaders.gl/core';
import {MVTWriter} from '@loaders.gl/tiles/mvt';
import {afterEach, beforeEach, describe, expect, test} from 'vitest';
import {BasemapLayer, registerBasemapProtocol, unregisterBasemapProtocol} from '../src/index';
import {TileFeatures} from '../src/tile-features';
import {type BackendPaintTestOptions, createBackendRenderer, type RenderView} from './backend-paint-tests';

/**
 * The tests of `within` and `distance` for one GPU backend: in filters and paint, for the tiles of a
 * GeoJSON source and for vector tiles that the tile worker decodes and filters. The browser suite of
 * this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** Four tiles of this zoom level meet at the center of the views. */
const TILE_ZOOM = 5;
const CORNER_TILE = {x: 17, y: 11};
const WORLD_SIZE = 512 * 2 ** TILE_ZOOM;

/** The longitude and latitude at pixels from the center of the views, on a map of zoom `TILE_ZOOM`. */
function at([x, y]: number[]): number[] {
  const mercatorY = Math.PI * (1 - (2 * (CORNER_TILE.y * 512 + y)) / WORLD_SIZE);
  return [
    ((CORNER_TILE.x * 512 + x) / WORLD_SIZE) * 360 - 180,
    (Math.atan(Math.sinh(mercatorY)) * 180) / Math.PI
  ];
}

const CENTER = at([0, 0]);

/** An area that covers the two columns of features in the west, in two of the tiles. */
const AREA = {
  type: 'Polygon',
  coordinates: [[[-56, -60], [-24, -60], [-24, 60], [-56, 60], [-56, -60]].map(at)]
};
/** The next column is about 6 pixels, and the one after it 34, from the area. A pixel is 1.6 km here. */
const NEAR = ['<', ['distance', AREA], 30_000];
const COLUMNS = [-48, -32, -16, 16, 32, 48];

/** Rows of boxes, lines and points. Their properties tell what the expressions must find. */
const FEATURES = COLUMNS.flatMap(x => {
  const properties = {inside: x < -24, near: x < 0};
  const createFeature = (y: number, geometry: {type: string; coordinates: unknown}) => ({
    tile: {x: CORNER_TILE.x - Number(x < 0), y: CORNER_TILE.y - Number(y < 0)},
    feature: {type: 'Feature', properties, geometry}
  });
  return [-1, 1].flatMap(side => {
    const [box, line, point] = [48, 30, 12].map(y => side * y);
    const ring = [[-5, 5], [5, 5], [5, -5], [-5, -5], [-5, 5]];
    return [
      createFeature(box, {type: 'Polygon', coordinates: [ring.map(([i, j]) => at([x + i, box + j]))]}),
      createFeature(line, {type: 'LineString', coordinates: [at([x - 5, line - 2]), at([x + 5, line + 2])]}),
      createFeature(point, {type: 'Point', coordinates: at([x, point])})
    ];
  });
});

const VIEWS: Record<string, RenderView> = {
  map: {
    view: new MapView({id: 'map'}),
    viewState: {longitude: CENTER[0], latitude: CENTER[1], zoom: TILE_ZOOM}
  },
  globe: {
    view: new GlobeView({id: 'globe', resolution: 5}),
    viewState: {longitude: CENTER[0], latitude: CENTER[1], zoom: TILE_ZOOM}
  },
  'projected view': {
    view: new CustomProjectionView({id: 'projected', crs: 'EPSG:32632'}),
    viewState: {center: [...CENTER, 0], zoom: TILE_ZOOM + 0.7}
  }
};

/** The colors of the features: those of the boxes and the points tell if they are in the area. */
const COLORS = {
  boxInside: '#ffff00',
  boxOutside: '#00ffff',
  line: '#0000ff',
  pointInside: '#ff0000',
  pointOutside: '#00ff00'
};

/** Boxes in the color of their place, the lines in the area, and points in the color of theirs. */
function createStyle(source: unknown, inside: unknown, near: unknown, isAtArea: unknown): any {
  const isVector = (source as {type: string}).type === 'vector';
  const createLayer = (id: string, type: string, geometryType: string, filter: unknown, paint: unknown) => ({
    id,
    type,
    source: 'features',
    ...(isVector && {'source-layer': 'features'}),
    filter: ['all', ['==', ['geometry-type'], geometryType], ...(filter ? [filter] : [])],
    paint
  });
  return {
    version: 8,
    sources: {features: source},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      createLayer('boxes', 'fill', 'Polygon', near, {
        'fill-color': ['case', isAtArea, COLORS.boxInside, COLORS.boxOutside]
      }),
      // One width and color for all lines: a map draws those of all tiles together.
      createLayer('lines', 'line', 'LineString', inside, {
        'line-color': COLORS.line,
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 3, 7, 5]
      }),
      createLayer('points', 'circle', 'Point', null, {
        'circle-radius': 5,
        'circle-color': ['case', inside, COLORS.pointInside, COLORS.pointOutside]
      })
    ]
  };
}

/** The number of pixels of a color, such as `#ff0000`. */
function countPixels({data}: ImageData, color: string): number {
  const channels = [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16));
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    count += Number(channels.every((value, channel) => Math.abs(data[i + channel] - value) < 5));
  }
  return count;
}

/** Registers the tests of `within` and `distance` for one GPU backend. */
export function defineWithinDistanceTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: within and distance`, () => {
    beforeEach(() => {
      registerBasemapProtocol('withintest', async ({url}) => {
        const [z, x, y] = url.match(/\d+/g)!.map(Number);
        const level = TILE_ZOOM - z;
        const features = FEATURES.filter(({tile}) => tile.x >> level === x && tile.y >> level === y);
        const collection = {type: 'FeatureCollection', features: features.map(({feature}) => feature)};
        const mvt = {tileIndex: {x, y, z}, layerName: 'features'};
        return {data: new Uint8Array(await encode(collection, MVTWriter as any, {mvt} as any))};
      });
    });
    afterEach(() => unregisterBasemapProtocol('withintest'));

    const SOURCES: Record<string, any> = {
      geojson: {
        type: 'geojson',
        data: {type: 'FeatureCollection', features: FEATURES.map(({feature}) => feature)}
      },
      vector: {
        type: 'vector',
        tiles: ['withintest://{z}/{x}/{y}'],
        maxzoom: TILE_ZOOM
      }
    };

    test.each(Object.keys(SOURCES).flatMap(type => Object.keys(VIEWS).map(view => [type, view])))(
      'read the geometry of the features of a %s source in a %s',
      async (type, view) => {
        // The worker of `MVTLoader`, which a globe and a projected view use, comes from the network.
        const loadOptions = {core: {worker: false}};
        const createLayer = (...conditions: [unknown, unknown, unknown]) =>
          new BasemapLayer({id: 'basemap', style: createStyle(SOURCES[type], ...conditions), loadOptions});
        const basemap = createLayer(['within', AREA], NEAR, ['==', ['distance', AREA], 0]);
        const actual = await render([basemap], VIEWS[view]);
        if (view === 'map') {
          // The lines of all tiles draw together, and the tile worker makes the vector tiles.
          const layers: Layer[] = (basemap as any).context.deck.layerManager.getLayers();
          expect(layers.filter(({id}) => id.includes('-map-path-'))).not.toHaveLength(0);
          const contents = layers.flatMap(({props}) => (props as any).tile?.content ?? []);
          expect(contents.length).toBeGreaterThan(0);
          expect(contents.every(content => content instanceof TileFeatures)).toBe(type === 'vector');
        }

        // The same map by the properties, in the same Deck, which needs less time than a new one.
        const reference = createLayer(['get', 'inside'], ['get', 'near'], ['get', 'inside']);
        const expected = await render([reference], {update: true});
        for (const [name, color] of Object.entries(COLORS)) {
          expect(countPixels(expected, color), name).toBeGreaterThan(20);
        }
        const isDifferent = (value: number, i: number) => value !== expected.data[i];
        expect(actual.data.filter(isDifferent)).toHaveLength(0);
      }
    );
  });
}
