// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {tile2DDeckAdapter} from '@deck.gl/geo-layers';
import {describe, expect, test} from 'vitest';
import {basemapTilesetAdapter, getBasemapTilesetAdapter, ProjectedTileset2D} from '../src/projected-tileset';

type Camera = {longitude?: number; latitude: number; zoom: number; pitch?: number; bearing?: number};
type TileIndex = {x: number; y: number; z: number};

/** The edge of the Web Mercator tiles. */
const EDGE = 85.0511287798066;

const createViewport = (camera: Camera) =>
  new GlobeViewport({width: 512, height: 512, longitude: 0, resolution: 1, ...camera} as any);
const createContext = (camera: Camera, options = {}) => ({
  viewState: createViewport(camera),
  tileSize: 512,
  ...options
});

/** The longitudes of the pixels of a view between the edge of the world and each pole. */
function getPoleLongitudes(camera: Camera): {north: number[]; south: number[]} {
  const viewport = createViewport(camera);
  const result = {north: [] as number[], south: [] as number[]};
  for (let x = 4; x < 512; x += 8) {
    for (let y = 4; y < 512; y += 8) {
      const [longitude, latitude] = viewport.unproject([x, y]);
      const [backX, backY] = viewport.project([longitude, latitude]);
      // A pixel beside the globe gets a point of the limb.
      if (Math.abs(latitude) > EDGE && Math.hypot(backX - x, backY - y) < 0.01) {
        result[latitude > 0 ? 'north' : 'south'].push(longitude);
      }
    }
  }
  return result;
}

/** The count of the tiles that draw a longitude at a pole. */
function countPoleTiles(indices: TileIndex[], longitude: number, isNorth: boolean): number {
  return indices.filter(({x, y, z}) => {
    const count = 2 ** z;
    return y === (isNorth ? 0 : count - 1) && Math.floor(((longitude + 180) / 360) * count) === x;
  }).length;
}

/** The numbers of tiles that draw the visible pixels at the poles: `[1]` if the tiles are complete. */
function getPoleCounts(indices: TileIndex[], camera: Camera): number[] {
  const {north, south} = getPoleLongitudes(camera);
  return [
    ...new Set([
      ...north.map(longitude => countPoleTiles(indices, longitude, true)),
      ...south.map(longitude => countPoleTiles(indices, longitude, false))
    ])
  ];
}

const isInside = (a: TileIndex, b: TileIndex) =>
  a.z >= b.z && a.x >> (a.z - b.z) === b.x && a.y >> (a.z - b.z) === b.y;

/** Views that show a pole: each one at three longitudes. */
const CAMERAS: Camera[] = [
  {latitude: 88, zoom: 0},
  {latitude: 60, zoom: 0, pitch: 30},
  {latitude: 80, zoom: 1, pitch: 60},
  {latitude: 88, zoom: 3},
  {latitude: 80, zoom: 4, pitch: 60},
  {latitude: 90, zoom: 6, pitch: 60},
  {latitude: 88, zoom: 11},
  {latitude: 88, zoom: 9.5, pitch: 60, bearing: 100},
  {latitude: -80, zoom: 2.6, pitch: 30, bearing: 180},
  {latitude: -88, zoom: 5, pitch: 75, bearing: 90}
].flatMap(camera => [0, 45, 100].map(longitude => ({...camera, longitude})));

describe('the tiles at the poles of a globe', () => {
  test('deck.gl leaves out tiles that show only at a pole', () => {
    const camera = {latitude: 88, zoom: 3};
    expect(getPoleCounts(tile2DDeckAdapter.getTileIndices(createContext(camera)), camera)).toContain(0);
  });

  test.each(CAMERAS)('one tile draws each pixel at a pole: %o', camera => {
    const {north, south} = getPoleLongitudes(camera);
    expect(north.length + south.length).toBeGreaterThan(0);
    for (const options of [{}, {tileSize: 256}, {zoomOffset: -0.5, maxZoom: 2}]) {
      const context = createContext(camera, options);
      const selected = tile2DDeckAdapter.getTileIndices(context);
      const indices = basemapTilesetAdapter.getTileIndices(context);
      expect(indices.slice(0, selected.length)).toEqual(selected);
      expect(getPoleCounts(indices, camera)).toEqual([1]);
      // No tile is in another one, which would draw it twice.
      const isDouble = (tile: TileIndex) => indices.some(other => other !== tile && isInside(tile, other));
      expect(indices.filter(isDouble)).toEqual([]);
      // The tiles are narrow at a pole: a few of a lower level are enough.
      expect(indices.length - selected.length).toBeLessThan(40);
    }
  });

  test.each([0, 45, 60, 75])('a view near the ground has only the tiles that it shows: pitch %d', pitch => {
    const camera = {latitude: 88, zoom: 11.9, pitch};
    const tiles = basemapTilesetAdapter.getTileIndices(createContext(camera));
    expect(getPoleCounts(tiles, camera)).toEqual([1]);
    expect(tiles.length).toBeLessThan(25);
  });

  test('a source with a high minZoom does not get all tiles of a row', () => {
    const getTiles = (minZoom: number) => {
      const camera = {latitude: 90, zoom: Math.min(minZoom, 11.9)};
      const tiles = basemapTilesetAdapter.getTileIndices(createContext(camera, {minZoom}));
      return {tiles, counts: getPoleCounts(tiles, camera)};
    };
    const {tiles, counts} = getTiles(5);
    expect(tiles).toHaveLength(32);
    expect(counts).toEqual([1]);
    // The view needs level 2 or 3 at the pole. At level 12, it shows 4,096 tiles.
    expect(getTiles(12).tiles).toEqual([]);
  });

  test('a view that shows no pole has the tiles of deck.gl', () => {
    for (const camera of [{latitude: 0, zoom: 3}, {latitude: 70, zoom: 6}, {latitude: -84, zoom: 9}]) {
      const context = createContext(camera);
      expect(basemapTilesetAdapter.getTileIndices(context)).toEqual(tile2DDeckAdapter.getTileIndices(context));
    }
  });

  test('the limits of a source hold at a pole', () => {
    const camera = {latitude: 88, zoom: 4};
    const getLevels = (options: object) =>
      basemapTilesetAdapter.getTileIndices(createContext(camera, options)).map(({z}) => z);
    expect(Math.max(...getLevels({}))).toBeGreaterThan(2);
    expect(new Set(getLevels({maxZoom: 2}))).toEqual(new Set([2]));
    // Below its `minZoom`, a source draws no tiles. A tile layer can also have limits for its visibility.
    expect(getLevels({minZoom: 6})).toEqual([]);
    expect(getLevels({visibleMinZoom: 6})).toEqual([]);
    expect(getLevels({visibleMaxZoom: 3})).toEqual([]);
    // The tiles outside the bounds of the source are not selected.
    const context = createContext(camera);
    expect(getBasemapTilesetAdapter(undefined, [-180, -90, 180, 60]).getTileIndices(context)).toEqual([]);
    const east = getBasemapTilesetAdapter(undefined, [0, -90, 180, 90]).getTileIndices(context);
    expect(east.length).toBeGreaterThan(0);
    expect(east.every(({x, z}) => x >= 2 ** (z - 1))).toBe(true);
  });

  test('a pick keeps the first and the last row of tiles, and tests the others by their boxes', () => {
    const context = {viewState: createViewport({latitude: 80, zoom: 2})} as any;
    const getBox = (x: number, y: number, z: number) =>
      basemapTilesetAdapter.getTileCullBoundingBox!(context, {x, y, z});
    // deck.gl does not drop a tile with such a box from a pick on a globe.
    expect(getBox(1, 0, 2)).toMatchObject({west: -90, east: 0, north: 90});
    expect(getBox(1, 3, 2)).toMatchObject({west: -90, east: 0, south: -90});
    expect(getBox(0, 0, 0)).toEqual({west: -180, south: -90, east: 180, north: 90});
    expect([getBox(1, 1, 2), getBox(1, 2, 2)]).toEqual([null, null]);
  });

  test('a tileset of raster tiles selects them too, and keeps them for a pick', () => {
    for (const camera of [{latitude: 80, zoom: 1, pitch: 60}, {latitude: 88, zoom: 4}]) {
      const tileset = new ProjectedTileset2D({
        getTileData: () => null,
        tileSize: 512,
        minZoom: 0,
        refinementStrategy: 'never'
      });
      tileset.update(createViewport(camera));
      const tiles = tileset.selectedTiles!;
      expect(getPoleCounts(tiles.map(tile => tile.index), camera)).toEqual([1]);
      const pixel = {x: 256, y: 256, width: 1, height: 1};
      const [longitude] = createViewport(camera).unproject([256.5, 256.5]);
      const picked = tiles.filter(tile => tileset.isTileVisible(tile, pixel)).map(tile => tile.index);
      expect(countPoleTiles(picked, longitude, true)).toBe(1);
      tileset.finalize();
    }
  });

  test('the tile of level 0 is there once for the two poles', () => {
    // deck.gl does not select the tile: the extent is on the far side.
    const options = {tileSize: 256, extent: [150, -85, 170, 85]};
    const viewState = new GlobeViewport({width: 1920, height: 1800, longitude: 0, latitude: 0, zoom: 0.5});
    expect(tile2DDeckAdapter.getTileIndices({viewState, ...options} as any)).toEqual([]);
    expect(basemapTilesetAdapter.getTileIndices({viewState, ...options} as any)).toEqual([{x: 0, y: 0, z: 0}]);
  });

  test('a tileset of raster tiles has the limits of its options at a pole', () => {
    const camera = {latitude: 88, zoom: 4};
    const getTiles = (options: object) => {
      const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize: 512, ...options} as any);
      tileset.update(createViewport(camera));
      const indices = tileset.selectedTiles!.map(tile => tile.index);
      tileset.finalize();
      return indices;
    };
    expect(getTiles({}).length).toBeGreaterThan(0);
    expect(getTiles({visibleMinZoom: 6})).toEqual([]);
    expect(getTiles({visibleMaxZoom: 3})).toEqual([]);
    const east = getTiles({tileBounds: [0, -90, 180, 90]});
    expect(east.length).toBeGreaterThan(0);
    expect(east.every(({x, z}) => x >= 2 ** (z - 1))).toBe(true);
  });
});
