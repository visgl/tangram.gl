// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  CompositeLayer,
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  type Layer,
  MapView
} from '@deck.gl/core';
import {_Tile2DLayer as Tile2DLayer} from '@deck.gl/geo-layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  type RenderView,
  SIZE
} from './backend-paint-tests';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of a view that draws a tile below its loaded descendants, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * While a tile loads, the map draws its nearest loaded ancestor in its place. That ancestor is also below
 * the loaded tiles next to it. MapLibre GL JS draws each pixel of a fill or a line from the tile of the
 * highest zoom level.
 */

/** A tile address, `{z}/{x}/{y}`. */
type TileName = string;
type Position = [x: number, y: number];
const VIEW_TYPES = ['map', 'globe', 'projected view'] as const;
type ViewType = (typeof VIEW_TYPES)[number];

const createView = (type: ViewType) =>
  type === 'map'
    ? new MapView({id: 'view'})
    : type === 'globe'
      ? new GlobeView({id: 'view', resolution: 10})
      : // UTM zone 34S: `CENTER` is near its central meridian.
        new CustomProjectionView({id: 'view', crs: 'EPSG:32734'});

/** A view state at a position in the world, as shares of its width from the northwest corner. */
function getViewState([x, y]: Position, zoom: number) {
  const longitude = 360 * x - 180;
  const latitude = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y)));
  return {longitude, latitude, center: [longitude, latitude, 0], zoom};
}

/** The tile that covers all views, and its center, where these four tiles of zoom level 4 meet. */
const PARENT = '3/4/4';
const CENTER: Position = [4.5 / 8, 4.5 / 8];
const FOUR_TILES = ['4/8/8', '4/8/9', '4/9/8', '4/9/9'];
/** Where tiles 5/17/16, 5/18/16, 5/17/17 and 5/18/17 meet. The left two are in tile 4/8/8. */
const EDGE: Position = [18 / 32, 17 / 32];

/** A point on the edge between tiles 4/8/8 and 4/8/9, near `CENTER`. */
const EDGE_POINT: Position = [8.95 / 16, 9 / 16];

/** The features of the tests lie on a grid. A cell has 32 CSS pixels at zoom 4. */
const CELL = 1 / 256;
const CELLS = Array.from({length: 256}, (_, index) => (index + 0.5) * CELL);
const square = ([x, y]: Position, size: number): Position[] => [
  [x - size, y - size], [x + size, y - size], [x + size, y + size], [x - size, y + size], [x - size, y - size]
];
const isNear = (value: number, tileIndex: number, count: number) =>
  value * count > tileIndex - 0.05 && value * count < tileIndex + 1.05;

/**
 * The features of a source layer in one tile, in tile coordinates from 0 to 1: the land everywhere, a road
 * and a place in each cell, buildings, and a station on an edge. They go on in the buffer of the tile,
 * except the places.
 */
function getTile(name: TileName, sourceLayer: unknown, buffer = 0.05) {
  const [z, x, y] = name.split('/').map(Number);
  const count = 2 ** z;
  const columns = CELLS.filter(value => isNear(value, x, count));
  const rows = CELLS.filter(value => isNear(value, y, count));
  const cells = rows.flatMap(row => columns.map((column): Position => [column, row]));
  const isInTile = ([left, top]: Position) =>
    Math.floor(left * count) === x && Math.floor(top * count) === y;
  const convert = (coordinates: any): any =>
    typeof coordinates[0] === 'number'
      ? [coordinates[0] * count - x, coordinates[1] * count - y]
      : coordinates.map(convert);
  const box = [x - 0.05, x + 1.05].map(value => value / count);
  return [
    {layerName: 'land', type: 'Polygon', coordinates: [square([(x + 0.5) / count, (y + 0.5) / count], (0.5 + buffer) / count)]},
    ...rows.map(row => ({layerName: 'roads', type: 'LineString', coordinates: box.map(edge => [edge, row])})),
    ...cells.filter(isInTile).map(coordinates => ({layerName: 'places', type: 'Point', coordinates})),
    ...cells.map(cell => ({layerName: 'buildings', type: 'Polygon', coordinates: [square(cell, CELL / 4)]})),
    ...(isNear(EDGE_POINT[0], x, count) && isNear(EDGE_POINT[1], y, count)
      ? [{layerName: 'stations', type: 'Point', coordinates: EDGE_POINT}]
      : [])
  ]
    .filter(({layerName}) => layerName === sourceLayer)
    .map(({layerName, type, coordinates}) => ({
      type: 'Feature',
      properties: {layerName, zoom: z},
      geometry: {type, coordinates: convert(coordinates)}
    }));
}

/**
 * The number of pixels that differ by more than `tolerance` in a channel. The lines of two zoom levels
 * have different vertices on a globe, which moves their antialiased edges by a part of a pixel.
 */
function countDifferences(a: ImageData, b: ImageData, tolerance = 30): number {
  let count = 0;
  for (let index = 0; index < a.data.length; index += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a.data[index + channel] - b.data[index + channel]) > tolerance)) {
      count++;
    }
  }
  return count;
}

/** The columns and rows of a DEM tile. */
const DEM_SIZE = 32;

/** The number of pixels that do not have a color, to 2 levels of each channel. */
function countOtherColors(image: ImageData, color: number[]): number {
  const page = new ImageData(image.width, image.height);
  page.data.forEach((_, index) => (page.data[index] = color[index % 4]));
  return countDifferences(image, page, 2);
}

/** The centers of four cells, one for each quarter of the canvas at zoom 5. */
const QUARTERS = [[32, 32], [96, 32], [32, 96], [96, 96]];
const getQuarters = (image: ImageData) => QUARTERS.map(([x, y]) => pixel(image, x, y));

const FILL = {
  type: 'fill',
  'source-layer': 'land',
  paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4}
};
/** The style layers of the tests, by name. Each is translucent, so a second layer of it is visible. */
const LAYERS: Record<string, Record<string, any>> = {
  'a fill': FILL,
  'a line': {
    type: 'line',
    'source-layer': 'roads',
    paint: {'line-color': '#ff0000', 'line-opacity': 0.4, 'line-width': 12}
  },
  'a circle': {
    type: 'circle',
    'source-layer': 'places',
    paint: {'circle-color': '#ff0000', 'circle-opacity': 0.4, 'circle-radius': 12}
  },
  // One layer draws the circles of all tiles.
  'a circle with a sort key': {
    type: 'circle',
    'source-layer': 'places',
    layout: {'circle-sort-key': ['get', 'zoom']},
    paint: {'circle-color': '#ff0000', 'circle-opacity': 0.4, 'circle-radius': 12}
  },
  'an extrusion': {
    type: 'fill-extrusion',
    'source-layer': 'buildings',
    paint: {'fill-extrusion-color': '#ff0000', 'fill-extrusion-opacity': 0.4, 'fill-extrusion-height': 100000}
  }
};

/** The layers that also draw below the tiles of a higher zoom level. */
const UNCOVERED_LAYERS: Record<ViewType, string[]> = {
  map: [],
  globe: ['an extrusion'],
  'projected view': ['a circle']
};

/** The color of a feature by the zoom level of its tile. */
const ZOOM_COLOR = ['match', ['get', 'zoom'], 3, '#0000ff', 4, '#00ff00', '#ff0000'];
/** The same colors at an opacity of 0.4 on a white page. */
const LEVEL_COLORS: Record<number, number[]> = {3: [153, 153, 255], 4: [153, 255, 153], 5: [255, 153, 153]};

/** Registers the tests of tiles that overlap while others load, for one GPU backend. */
export function defineTileOverlapTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  type DrawOptions = {
    /** The view states that load first, and the last one. */
    views?: (ReturnType<typeof getViewState> & {pitch?: number; bearing?: number})[];
    /** The tiles that do not load. */
    waiting?: TileName[];
    /** The tiles without features. */
    empty?: TileName[];
    /** The size of the land outside of a tile, as a share of the tile. */
    buffer?: number;
    /** The tiles that the last view draws. */
    drawn?: TileName[];
    /** The elevation of a pixel in each DEM tile of a terrain, which has `DEM_SIZE` columns and rows. */
    getElevation?: (column: number, row: number) => number;
    inspect?: RenderView['inspect'];
  };

  /**
   * Draws one style layer in the last view, after the tiles of the other views loaded. `drawLoaded` loads
   * the tiles that wait, and draws the same view again.
   */
  const draw = async (
    viewType: ViewType,
    layer: Record<string, unknown>,
    {
      views = [getViewState(CENTER, 3), getViewState(CENTER, 4)],
      waiting = [],
      empty = [],
      buffer,
      drawn = FOUR_TILES,
      getElevation,
      inspect
    }: DrawOptions = {}
  ) => {
    const getDrawnTiles = (tileLayer: any): TileName[] =>
      [...tileLayer.state.tilesetViews.values()].flatMap(view =>
        view.visibleTiles.map(({index: {x, y, z}}: any) => `${z}/${x}/${y}`)
      );
    const isLayerReady = (tileNames: TileName[]) => (layer: Layer) => {
      if (layer instanceof CompositeLayer && !(layer instanceof Tile2DLayer)) {
        return true;
      }
      if ((layer.props as any).styleSourceId !== 'tiles') {
        return layer.isLoaded;
      }
      // A globe also draws tiles around the view.
      const tiles = getDrawnTiles(layer);
      return (
        tileNames.every(name => tiles.includes(name)) && tiles.includes(PARENT) === tileNames.includes(PARENT)
      );
    };
    let load = () => {};
    const loaded = new Promise<void>(resolve => {
      load = resolve;
    });
    const layers = [
      new BasemapLayer({
        id: 'basemap',
        pickable: true,
        style: {
          version: 8,
          sources: {
            tiles: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt']},
            dem: {type: 'raster-dem', tiles: ['https://dem.test/{z}/{x}/{y}.png'], encoding: 'terrarium'}
          },
          terrain: getElevation && {source: 'dem'},
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
            {id: 'layer', source: 'tiles', ...layer}
          ]
        },
        fetch: async (url: string) => {
          const name = /(\d+\/\d+\/\d+)\.mvt/.exec(url)![1];
          if (waiting.includes(name)) {
            await loaded;
          }
          return empty.includes(name) ? [] : getTile(name, layer['source-layer'], buffer);
        },
        loadOptions: {fetch: () => createTerrariumTile(DEM_SIZE, getElevation)}
      } as any)
    ];
    // The scale of a projected view does not grow with the latitude, as that of a map does.
    const viewStates =
      viewType === 'projected view' ? views.map(view => ({...view, zoom: view.zoom + 0.2})) : views;
    const image = await render(layers, {
      view: createView(viewType),
      viewState: viewStates[viewStates.length - 1],
      previousViewStates: viewStates.slice(0, -1),
      isLayerReady: isLayerReady(drawn),
      inspect
    });
    const drawLoaded = () => {
      load();
      return render(layers, {update: true, isLayerReady: isLayerReady(FOUR_TILES)});
    };
    return {image, drawLoaded};
  };

  /**
   * One of the four tiles in the view does not load: its parent is below the other three. The tiles wait for
   * a nearer tile that loads. On a globe, those in the south are nearer to the center of the view.
   */
  const LOADING: DrawOptions = {waiting: ['4/8/8'], drawn: [PARENT, '4/8/9', '4/9/8', '4/9/9']};

  describe.each(VIEW_TYPES)(`${deviceType}: a tile below its loaded children, %s`, viewType => {
    const names = Object.keys(LAYERS).filter(name => !UNCOVERED_LAYERS[viewType].includes(name));
    test.each(names)('%s draws each pixel once', async name => {
      const {image, drawLoaded} = await draw(viewType, LAYERS[name], LOADING);
      const loadedImage = await drawLoaded();
      expect(pixel(loadedImage, SIZE / 2 - 16, SIZE / 2 - 16)[1]).toBeLessThan(200);
      expect(countDifferences(image, loadedImage)).toBe(0);
    });

    test('a fill without a buffer draws each pixel once', async () => {
      // An outline would be visible at the edges of the tiles.
      const layer = {...FILL, paint: {...FILL.paint, 'fill-antialias': false}};
      const {image} = await draw(viewType, layer, {...LOADING, buffer: 0});
      // On a globe and in a projected view, the edges of the tiles are not at the edges of the pixels. The
      // land has antialiased edges there, and the parent does not. These edges are as long as the canvas.
      expect(countOtherColors(image, LEVEL_COLORS[5])).toBeLessThan(viewType === 'map' ? 1 : SIZE);
    });

    test.skipIf(viewType === 'projected view').each([
      ['a circle', 'north', '4/8/8'],
      ['a circle', 'south', '4/8/9'],
      ['a circle with a sort key', 'north', '4/8/8'],
      ['a circle with a sort key', 'south', '4/8/9']
    ])('%s on the edge of two tiles draws once while the tile in the %s loads', async (name, _side, waiting) => {
      const {image} = await draw(viewType, {...LAYERS[name], 'source-layer': 'stations'}, {
        waiting: [waiting],
        drawn: [PARENT, ...FOUR_TILES.filter(name => name !== waiting)]
      });
      expectColor(pixel(image, 38, 64), [255, 153, 153]);
    });

    test('a fill has no gaps between the tiles in a tilted view', async () => {
      const views = [3, 4.3].map(zoom => ({...getViewState(CENTER, zoom), pitch: 40, bearing: 30}));
      const {image} = await draw(viewType, FILL, {...LOADING, views});
      // On a map, the shaders cut the tiles at interpolated coordinates, which have a small error. So a few
      // pixels on the edges have no tile or two tiles, also when all tiles are loaded.
      expect(countOtherColors(image, LEVEL_COLORS[5])).toBeLessThan(viewType === 'map' ? 20 : 1);
    });

    test.each(
      ['a fill', 'a circle', 'a circle with a sort key'].filter(name => names.includes(name))
    )('%s shows the highest of three zoom levels', async name => {
      const {type, paint, ...layer} = LAYERS[name];
      const style = {...layer, type, paint: {...paint, [`${type}-color`]: ZOOM_COLOR}};
      const {image} = await draw(viewType, style, {
        views: [
          getViewState(CENTER, 3),
          // The center of tile 4/8/8
          getViewState([17 / 32, 17 / 32], 4),
          getViewState(EDGE, 5)
        ],
        waiting: ['5/17/16', '5/18/16'],
        drawn: [PARENT, '4/8/8', '5/17/17', '5/18/17']
      });
      const colors = getQuarters(image);
      [4, 3, 5, 5].forEach((zoom, index) => expectColor(colors[index], LEVEL_COLORS[zoom]));
    });

    test('an empty tile shows and picks nothing of its parent', async () => {
      const zooms: unknown[] = [];
      const {image} = await draw(viewType, FILL, {
        ...LOADING,
        empty: ['4/9/9'],
        inspect: async deck => {
          for (const [x, y] of QUARTERS) {
            const picked = await deck.pickObjectAsync({x, y});
            zooms.push(picked?.object?.properties.zoom);
          }
        }
      });
      const colors = getQuarters(image);
      colors.slice(0, 3).forEach(color => expectColor(color, [255, 153, 153]));
      expectColor(colors[3], [255, 255, 255]);
      expect(zooms).toEqual([3, 4, 4, undefined]);
    });
  });

  test(`${deviceType}: a fill on a terrain draws each pixel once while a tile loads`, async () => {
    const layer = {...FILL, paint: {...FILL.paint, 'fill-antialias': false}};
    const turn = (2 * Math.PI) / DEM_SIZE;
    const getElevation = (column: number, row: number) =>
      1000 + 1000 * Math.sin(column * turn) * Math.sin(row * turn);
    const {image} = await draw('map', layer, {...LOADING, getElevation});
    expect(countOtherColors(image, LEVEL_COLORS[5])).toBe(0);
  });
}
