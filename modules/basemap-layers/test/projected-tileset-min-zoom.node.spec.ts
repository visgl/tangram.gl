// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {beforeAll, beforeEach, describe, expect, test, vi} from 'vitest';
import {_CustomProjectionViewport as CustomProjectionViewport, WebMercatorViewport} from '@deck.gl/core';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {getProjectedTileIndices} from '../src/projected-tile-selection';
import {basemapTilesetAdapter, ProjectedTileset2D} from '../src/projected-tileset';

vi.mock('../src/projected-tile-selection', async importOriginal => {
  const original = await importOriginal<typeof import('../src/projected-tile-selection')>();
  return {...original, getProjectedTileIndices: vi.fn(original.getProjectedTileIndices)};
});

type CRS = ConstructorParameters<typeof CustomProjectionViewport>[0]['crs'];

let viewport: CustomProjectionViewport;

beforeAll(async () => {
  const utm: CRS = await projectionEngine.getCRS('EPSG:32632');
  viewport = new CustomProjectionViewport({crs: utm, center: [10.5, 48, 0], zoom: 13, width: 800, height: 600});
});

beforeEach(() => {
  vi.mocked(getProjectedTileIndices).mockClear();
});

/** The `minZoom` of each call to `getProjectedTileIndices` since the last clear. */
const getReceivedMinZooms = () => vi.mocked(getProjectedTileIndices).mock.calls.map(([, options]) => options.minZoom);

describe('the source minZoom reaches the projected tile selection', () => {
  test('ProjectedTileset2D passes its minZoom to getProjectedTileIndices', () => {
    const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize: 512, minZoom: 3, maxZoom: 14});
    tileset.update(viewport);
    expect(getReceivedMinZooms()).toEqual([3]);
    tileset.finalize();
  });

  test('the basemap tileset adapter passes its minZoom to getProjectedTileIndices', () => {
    basemapTilesetAdapter.getTileIndices({tileSize: 512, minZoom: 3, maxZoom: 14, extent: null, viewState: viewport});
    expect(getReceivedMinZooms()).toEqual([3]);
  });
});

describe('the minZoom is a zoom of tiles', () => {
  // The zoom of the tiles is rounded, as in MapLibre GL JS.
  test.each([
    {tileSize: 256, firstZoom: 4.5},
    {tileSize: 512, firstZoom: 5.5},
    {tileSize: 1024, firstZoom: 6.5}
  ])('a map has tiles of $tileSize pixels from zoom $firstZoom', ({tileSize, firstZoom}) => {
    const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize, minZoom: 6, maxZoom: 14});
    const getTileZooms = (zoom: number) => {
      tileset.update(new WebMercatorViewport({width: 512, height: 512, longitude: 9, latitude: 47, zoom}));
      return new Set(tileset.selectedTiles!.map(({index}) => index.z));
    };
    expect(getTileZooms(firstZoom - 0.01)).toEqual(new Set());
    expect(getTileZooms(firstZoom)).toEqual(new Set([6]));
    expect(getTileZooms(firstZoom + 1)).toEqual(new Set([7]));
    tileset.finalize();
  });

  test('a TileLayer gets no limit for the zoom of the view', () => {
    const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize: 256, minZoom: 6, maxZoom: 14});
    expect(tileset.minZoom).toBe(6);
    expect(tileset.unroundedMinZoom).toBeUndefined();
    tileset.finalize();
  });
});

describe('a hidden tileset', () => {
  test('selects no tiles, and selects them again when it is shown', () => {
    const tileset = new ProjectedTileset2D({getTileData: () => null, tileSize: 512, minZoom: 3, maxZoom: 14});
    tileset.update(viewport);
    const shown = tileset.selectedTiles?.length ?? 0;
    expect(shown).toBeGreaterThan(0);
    tileset.setOptions({hidden: true} as any);
    tileset.update(viewport);
    expect(tileset.selectedTiles).toEqual([]);
    // The cache keeps the tiles.
    expect(tileset.tiles.length).toBeGreaterThanOrEqual(shown);
    tileset.setOptions({hidden: false} as any);
    tileset.update(viewport);
    expect(tileset.selectedTiles?.length).toBe(shown);
    tileset.finalize();
  });
});
