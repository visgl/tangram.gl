// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {tile2DDeckAdapter} from '@deck.gl/geo-layers';
import {describe, expect, test} from 'vitest';
import {basemapTilesetAdapter, getBasemapTilesetAdapter, ProjectedTileset2D} from '../src/projected-tileset';

type Camera = {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch?: number;
  bearing?: number;
  width?: number;
  height?: number;
};
type TileIndex = {x: number; y: number; z: number};

/** The edge of the Web Mercator tiles. */
const EDGE = 85.0511287798066;

/** deck.gl selects no tile for this view. */
const EMPTY_VIEW: Camera = {longitude: 32.47, latitude: -7.37, zoom: 9.75, pitch: 41, bearing: 6};

const createViewport = (camera: Camera) => new GlobeViewport({width: 512, height: 512, ...camera} as any);
const createContext = (camera: Camera, options = {}) => ({
  viewState: createViewport(camera),
  tileSize: 512,
  ...options
});
const getKey = ({x, y, z}: TileIndex) => `${z}/${x}/${y}`;

/** The tiles that are there two times, or that are in another tile. */
function getDoubleTiles(indices: TileIndex[]): TileIndex[] {
  const keys = new Set(indices.map(getKey));
  const isInOther = ({x, y, z}: TileIndex) =>
    Array.from({length: z}, (_, parent) => getKey({x: x >> (z - parent), y: y >> (z - parent), z: parent})).some(
      key => keys.has(key)
    );
  return indices.filter((tile, index) => isInOther(tile) || indices.findIndex(other => getKey(other) === getKey(tile)) < index);
}

/** The numbers of tiles that hold the visible pixels of a grid: `[1]` if the tiles are complete. */
function getTileCounts(indices: TileIndex[], camera: Camera, columns = 32): number[] {
  const viewport = createViewport(camera);
  const keys = new Set(indices.map(getKey));
  const counts = new Set<number>();
  const step = viewport.width / columns;
  for (let x = step / 2; x < viewport.width; x += step) {
    for (let y = step / 2; y < viewport.height; y += step) {
      const [longitude, latitude] = viewport.unproject([x, y]);
      const [backX, backY] = viewport.project([longitude, latitude]);
      // A pixel beside the globe gets a point of the limb.
      if (Math.abs(latitude) > EDGE || Math.hypot(backX - x, backY - y) > 0.01) continue;
      const column = (longitude + 180) / 360;
      const row = 0.5 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI);
      let count = 0;
      for (let z = 0; z <= 13; z++) {
        if (keys.has(getKey({x: Math.floor(column * 2 ** z), y: Math.floor(row * 2 ** z), z}))) count++;
      }
      counts.add(count);
    }
  }
  return [...counts].sort();
}

/** Whether a view shows a part of a tile: one of 200 x 200 points of the tile. */
function isTileShown({x, y, z}: TileIndex, camera: Camera): boolean {
  const viewport = createViewport(camera);
  const steps = Array.from({length: 201}, (_, index) => index / 200);
  return steps.some(dx =>
    steps.some(dy => {
      const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + dy)) / 2 ** z)));
      const position = [((x + dx) / 2 ** z) * 360 - 180, (latitude * 180) / Math.PI, 0];
      const point = viewport.projectPosition(position);
      const isBeforeHorizon = point.reduce((sum, value, axis) => sum + value * viewport.cameraPosition[axis], 0) > 256 ** 2;
      const [left, top] = viewport.project(position);
      return isBeforeHorizon && left >= 0 && left <= viewport.width && top >= 0 && top <= viewport.height;
    })
  );
}

/** Views where deck.gl leaves out tiles: longitude, latitude, zoom, pitch and bearing. */
const VIEWS_WITH_HOLES: Camera[] = [
  // A tile that a tilted view shows beyond the north pole.
  [15, 75, 2, 60, 90],
  // Tiles whose surface goes out of the box that deck.gl tests.
  [30, 60, 3.5, 0, 0],
  [20.25, -66.97, 5.37, 18, 98],
  [-134.12, -67.52, 5.92, 43, 79],
  [-32.46, -67.67, 7.44, 25, 277],
  [136.86, 67.61, 8.82, 19, 177],
  [96.25, 67.26, 9.1, 0, 156],
  [-170.62, -79.27, 10.83, 9, 14],
  [11.31, 5.99, 11.22, 56, 144],
  [-104.66, -0.42, 11.65, 46, 354],
  [0, 45, 11.99, 60, 90]
].map(([longitude, latitude, zoom, pitch, bearing]) => ({longitude, latitude, zoom, pitch, bearing}));

describe('the tiles of a globe', () => {
  // If this test fails, deck.gl has a better selection. Then `globe-tile-selection.ts` can go.
  test('deck.gl leaves out tiles that show', () => {
    expect(tile2DDeckAdapter.getTileIndices(createContext(EMPTY_VIEW))).toEqual([]);
    for (const camera of VIEWS_WITH_HOLES) {
      expect(getTileCounts(tile2DDeckAdapter.getTileIndices(createContext(camera)), camera)).toContain(0);
    }
  });

  test.each([EMPTY_VIEW, ...VIEWS_WITH_HOLES])('one tile draws each pixel: %o', camera => {
    for (const options of [{}, {tileSize: 256}, {zoomOffset: -0.5}, {maxZoom: 5}]) {
      const indices = basemapTilesetAdapter.getTileIndices(createContext(camera, options));
      expect(getTileCounts(indices, camera)).toEqual([1]);
      expect(getDoubleTiles(indices)).toEqual([]);
    }
  });

  test('one tile draws each pixel of random views, and each added tile shows', () => {
    let seed = 7;
    const getRandom = (from: number, to: number) => {
      seed = (seed * 16807) % 2147483647;
      return from + ((to - from) * seed) / 2147483647;
    };
    let changedCount = 0;
    for (let index = 0; index < 500; index++) {
      const camera = {
        longitude: getRandom(-180, 180),
        latitude: getRandom(-90, 90),
        zoom: getRandom(0, 12),
        pitch: getRandom(0, 60),
        bearing: getRandom(0, 360),
        width: Math.round(getRandom(200, 1600)),
        height: Math.round(getRandom(200, 1200))
      };
      const selected = tile2DDeckAdapter.getTileIndices(createContext(camera));
      const indices = basemapTilesetAdapter.getTileIndices(createContext(camera));
      expect(indices.slice(0, selected.length)).toEqual(selected);
      // A view of a pole can show nothing of the Web Mercator world. Then there is no count.
      expect([[1], []], JSON.stringify(camera)).toContainEqual(getTileCounts(indices, camera));
      expect(getDoubleTiles(indices), JSON.stringify(camera)).toEqual([]);
      // The first and the last row can show only at a pole. `globe-pole-tiles.node.spec.ts` tests them.
      const added = indices.slice(selected.length).filter(({y, z}) => y > 0 && y < 2 ** z - 1);
      expect(added.filter(tile => !isTileShown(tile, camera)), JSON.stringify(camera)).toEqual([]);
      changedCount += Number(added.length > 0);
    }
    expect(changedCount).toBeGreaterThan(10);
    expect(changedCount).toBeLessThan(50);
  });

  test.each([EMPTY_VIEW, ...VIEWS_WITH_HOLES.slice(4)])('the added tiles have the levels of deck.gl: %o', camera => {
    // After a turn of 22.5 degrees, the tiles from level 4 are the same ones, but the large tiles are other ones.
    const getTurnedKeys = (turn: number) => {
      const longitude = ((camera.longitude + turn * 22.5 + 540) % 360) - 180;
      const indices = tile2DDeckAdapter.getTileIndices(createContext({...camera, longitude}));
      const isComplete = !getTileCounts(indices, {...camera, longitude}).includes(0);
      const getColumn = ({x, z}: TileIndex) => (x - turn * 2 ** (z - 4) + 2 ** (z + 1)) % 2 ** z;
      return isComplete ? indices.map(tile => getKey({...tile, x: getColumn(tile)})) : null;
    };
    const turned = Array.from({length: 15}, (_, turn) => getTurnedKeys(turn + 1)).find(keys => keys);
    const {length} = tile2DDeckAdapter.getTileIndices(createContext(camera));
    const added = basemapTilesetAdapter.getTileIndices(createContext(camera)).slice(length);
    expect(added.length).toBeGreaterThan(0);
    expect(turned).toEqual(expect.arrayContaining(added.map(getKey)));
  });

  test('the limits of a source hold', () => {
    const getTiles = (options: object, adapter = basemapTilesetAdapter): TileIndex[] =>
      adapter.getTileIndices(createContext(EMPTY_VIEW, options));
    const getLevels = (options: object) => new Set(getTiles(options).map(({z}) => z));
    // The far tiles of a tilted view have a lower level.
    expect(getLevels({})).toEqual(new Set([9, 10]));
    expect(getLevels({tileSize: 256})).toEqual(new Set([10, 11]));
    expect(getLevels({minZoom: 10})).toEqual(new Set([10]));
    expect(getLevels({maxZoom: 6})).toEqual(new Set([6]));
    // Below its `minZoom`, a source draws no tiles. A tile layer can also have limits for its visibility.
    expect(getTiles({minZoom: 11})).toEqual([]);
    expect(getTiles({visibleMinZoom: 10})).toEqual([]);
    expect(getTiles({visibleMaxZoom: 9})).toEqual([]);
  });

  test('the tiles are in the extent of a layer and in the bounds of a source', () => {
    const extent: [number, number, number, number] = [32.3, -7.6, 32.45, -7.3];
    const getTiles = (options: object, adapter = basemapTilesetAdapter) =>
      adapter.getTileIndices(createContext(EMPTY_VIEW, options)).map(getKey);
    const tiles = getTiles({});
    const tilesInExtent = getTiles({extent});
    expect(tilesInExtent.length).toBeGreaterThan(0);
    expect(tilesInExtent.length).toBeLessThan(tiles.length);
    expect(tiles).toEqual(expect.arrayContaining(tilesInExtent));
    expect(getTiles({}, getBasemapTilesetAdapter(undefined, extent))).toEqual(tilesInExtent);
    // With an extent, a view below the `minZoom` has tiles too.
    const fineTiles = getTiles({extent, minZoom: 12});
    expect(fineTiles.length).toBeGreaterThan(0);
    expect(fineTiles.every(key => key.startsWith('12/'))).toBe(true);
    expect(getTiles({extent: [100, 10, 101, 11]})).toEqual([]);
  });

  test('a view that shows only a pole has the tiles of the pole', () => {
    const camera = {longitude: 0, latitude: 90, zoom: 11, height: 80};
    const getTiles = (adapter = basemapTilesetAdapter) => adapter.getTileIndices(createContext(camera)).map(getKey);
    expect(getTiles()).toEqual(['1/0/0', '1/1/0']);
    expect(getTiles(getBasemapTilesetAdapter(undefined, [-170, -80, -160, -60]))).toEqual([]);
  });

  test('a view below zoom 0 has the tiles of deck.gl', () => {
    for (const options of [{}, {minZoom: 0}, {minZoom: -1}, {minZoom: 1}]) {
      const context = createContext({longitude: 0, latitude: 0, zoom: -2}, options);
      expect(basemapTilesetAdapter.getTileIndices(context)).toEqual(tile2DDeckAdapter.getTileIndices(context));
    }
  });

  test('a view beside the globe has no tiles', () => {
    // The offset is ten times the radius of the earth.
    const position = [6.4e7, 0, 0];
    const viewState = new GlobeViewport({width: 512, height: 512, longitude: 0, latitude: 0, zoom: 0, position});
    expect(basemapTilesetAdapter.getTileIndices({viewState, tileSize: 512})).toEqual([]);
  });

  test('a tileset of raster tiles has the tiles that deck.gl leaves out', () => {
    for (const camera of [EMPTY_VIEW, ...VIEWS_WITH_HOLES]) {
      const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize: 512});
      tileset.update(createViewport(camera));
      expect(getTileCounts(tileset.selectedTiles!.map(tile => tile.index), camera)).toEqual([1]);
      tileset.finalize();
    }
  });
});
