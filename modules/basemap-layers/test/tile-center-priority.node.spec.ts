// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import {
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  OrthographicViewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {BasemapLayer} from '../src/basemap-layer';
import {TileCenterPriority, type TileIndex} from '../src/tile-center-priority';

/** The tiles in the order of their priority; equal priorities keep their order. */
function sortByPriority(priority: TileCenterPriority, tiles: TileIndex[]): TileIndex[] {
  return [...tiles].sort((a, b) => priority.getPriority(a) - priority.getPriority(b));
}

const id = ({x, y, z}: TileIndex) => `${z}/${x}/${y}`;

describe('TileCenterPriority', () => {
  test('orders the tiles of a map view as MapLibre GL JS does, from the view center outward', () => {
    const priority = new TileCenterPriority();
    priority.noteViewport(
      new WebMercatorViewport({width: 800, height: 900, longitude: -122.4194, latitude: 37.7749, zoom: 12})
    );
    // The order of the tile traversal, by rows.
    const tiles = [654, 655].flatMap(x => [1582, 1583, 1584].map(y => ({x, y, z: 12})));
    // The order in which MapLibre GL JS 6.13.0 requests the tiles of this view.
    expect(sortByPriority(priority, tiles).map(id)).toEqual([
      '12/655/1583',
      '12/654/1583',
      '12/655/1582',
      '12/654/1582',
      '12/655/1584',
      '12/654/1584'
    ]);
  });

  test('compares tiles of different zooms in world units', () => {
    const priority = new TileCenterPriority();
    priority.noteViewport(new WebMercatorViewport({width: 64, height: 64, longitude: 0, latitude: 0, zoom: 3}));
    // The center of the coarse tile is farther from the view center than the center of the fine one.
    expect(priority.getPriority({x: 1, y: 1, z: 2})).toBeGreaterThan(priority.getPriority({x: 7, y: 7, z: 4}));
    expect(priority.getPriority({x: 0, y: 0, z: 0})).toBe(0);
  });

  test('measures across the antimeridian where that is shorter', () => {
    const priority = new TileCenterPriority();
    priority.noteViewport(new WebMercatorViewport({width: 64, height: 64, longitude: 179.9, latitude: 0, zoom: 3}));
    const east = {x: 0, y: 4, z: 3};
    const west = {x: 5, y: 4, z: 3};
    expect(priority.getPriority(east)).toBeLessThan(priority.getPriority(west));
    // A copy of a tile in the next world has the priority of the tile.
    expect(priority.getPriority({x: 8, y: 4, z: 3})).toBeCloseTo(priority.getPriority(east), 12);
  });

  test('takes the nearest center of several views, and forgets a view without a center', async () => {
    const priority = new TileCenterPriority();
    const tile = {x: 0, y: 0, z: 2};
    priority.noteViewport(new WebMercatorViewport({id: 'main', width: 64, height: 64, longitude: 90, latitude: -60, zoom: 4}));
    const far = priority.getPriority(tile);
    priority.noteViewport(new WebMercatorViewport({id: 'minimap', width: 64, height: 64, longitude: -130, latitude: 70, zoom: 4}));
    expect(priority.getPriority(tile)).toBeLessThan(far);
    // The minimap becomes a projected view: its center no longer counts.
    const crs = await projectionEngine.getCRS('EPSG:32632');
    priority.noteViewport(
      new CustomProjectionViewport({id: 'minimap', crs, center: [9, 50, 0], zoom: 8, width: 64, height: 64} as any)
    );
    expect(priority.getPriority(tile)).toBe(far);
  });

  test('gives all tiles the priority 0 in a projected or a non-geospatial view', async () => {
    const tiles = [{x: 3, y: 0, z: 2}, {x: 1, y: 2, z: 2}, {x: 0, y: 0, z: 0}];
    const crs = await projectionEngine.getCRS('EPSG:32632');
    for (const viewport of [
      new CustomProjectionViewport({crs, center: [9, 50, 0], zoom: 8, width: 64, height: 64} as any),
      new OrthographicViewport({width: 64, height: 64})
    ]) {
      const priority = new TileCenterPriority();
      priority.noteViewport(viewport as any);
      expect(tiles.map(tile => priority.getPriority(tile))).toEqual([0, 0, 0]);
    }
    expect(new TileCenterPriority().getPriority({x: 1, y: 1, z: 1})).toBe(0);
  });

  test('measures on the sphere in a globe view, where Web Mercator stretches the poles', () => {
    const priority = new TileCenterPriority();
    priority.noteViewport(new GlobeViewport({width: 64, height: 64, longitude: 0, latitude: 89, zoom: 2}));
    // Near the pole, a tile on the far side of the pole is near on the sphere; in Web Mercator
    // world units it is the farthest tile of its row.
    const acrossThePole = {x: 2, y: 0, z: 2};
    const southOfCenter = {x: 2, y: 1, z: 2};
    expect(priority.getPriority(acrossThePole)).toBeLessThan(priority.getPriority(southOfCenter));
    // The squared chord on the unit sphere: at most 4.
    expect(priority.getPriority({x: 0, y: 3, z: 2})).toBeLessThanOrEqual(4);
  });
});

const style: any = {
  version: 8,
  sources: {tiles: {type: 'vector', maxzoom: 14, tiles: ['https://example.com/{z}/{x}/{y}.pbf']}},
  layers: [{id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'}]
};

/** A basemap whose tile requests wait until the test lets them end. */
function createBasemap(zoomLoadDelay = 0) {
  const pending: (() => void)[] = [];
  const fetch = vi.fn((_url: string) => new Promise<unknown[]>(resolve => pending.push(() => resolve([]))));
  const basemap = new BasemapLayer({id: 'test', style, fetch, zoomLoadDelay} as any);
  basemap.initializeState();
  basemap.state.resolvedStyle = style;
  basemap.context = {viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})} as any;
  const [layer]: any[] = basemap.renderLayers();
  const tileset = layer.props.data;
  const fetched = () => fetch.mock.calls.map(([url]) => String(url).match(/(\d+\/\d+\/\d+)\.pbf/)![1]);
  /** Lets the requests that were made end, and frees their slots. */
  const finish = () => pending.splice(0).forEach(resolve => resolve());
  return {basemap, fetch, fetched, finish, tileset};
}

/** Selects the tiles of the main view at a center and a zoom: this records the view center. */
function select(tileset: any, longitude: number, latitude: number, zoom: number) {
  tileset.getTileIndices({
    viewState: new WebMercatorViewport({width: 64, height: 64, longitude, latitude, zoom}),
    maxZoom: 14,
    minZoom: 0
  });
}

/** Waits long enough for queued requests to take free slots. */
function settle() {
  return new Promise(resolve => setTimeout(resolve, 20));
}

/** The z/x/y of each tile of a 4 × 4 block of zoom 4, in rows from the top left. */
const BLOCK = Array.from({length: 16}, (_, i) => `4/${6 + (i % 4)}/${6 + Math.floor(i / 4)}`);

describe('BasemapLayer center-first tile requests', () => {
  test('requests the tile at the view center first, then the tiles around it', async () => {
    const {basemap, fetched, finish, tileset} = createBasemap();
    // The view center is the center of tile 4/8/8, at the bottom right of the block.
    select(tileset, 11.25, -11.1, 4);
    const tiles = BLOCK.map(key => {
      const [z, x, y] = key.split('/').map(Number);
      return tileset.getTile({x, y, z}, true);
    });
    await vi.waitFor(() => expect(fetched()).toHaveLength(6));
    // Six request slots: the six tiles nearest the view center take them, nearest first.
    expect(fetched()[0]).toBe('4/8/8');
    const byDistance = sortByPriority(basemap.state.tileCenterPriority, tiles.map(tile => tile.index)).map(id);
    expect(fetched()).toEqual(byDistance.slice(0, 6));
    // As the slots free, the others follow, nearest first.
    while (fetched().length < tiles.length) {
      const count = fetched().length;
      finish();
      await vi.waitFor(() => expect(fetched().length).toBeGreaterThan(count));
    }
    expect(fetched()).toEqual(byDistance);
    finish();
    basemap.finalizeState();
  });

  test('keeps the order of tiles at the same distance', async () => {
    const {basemap, fetched, finish, tileset} = createBasemap();
    // The view center is the corner of the four tiles: all four are at the same distance.
    select(tileset, 0, 0, 2);
    const order = [
      {x: 2, y: 2, z: 2},
      {x: 1, y: 1, z: 2},
      {x: 2, y: 1, z: 2},
      {x: 1, y: 2, z: 2}
    ];
    for (const index of order) {
      tileset.getTile(index, true);
    }
    await vi.waitFor(() => expect(fetched()).toHaveLength(4));
    expect(fetched()).toEqual(order.map(id));
    finish();
    basemap.finalizeState();
  });

  test('reads the view center when a slot frees: a pan reorders the waiting tiles', async () => {
    const {basemap, fetched, finish, tileset} = createBasemap();
    select(tileset, 11.25, -11.1, 4);
    for (const key of BLOCK) {
      const [z, x, y] = key.split('/').map(Number);
      tileset.getTile({x, y, z}, true);
    }
    await vi.waitFor(() => expect(fetched()).toHaveLength(6));
    // The view pans to the center of tile 4/6/6, at the top left of the block.
    select(tileset, -33.75, 31.95, 4);
    finish();
    await vi.waitFor(() => expect(fetched()).toHaveLength(12));
    expect(fetched()[6]).toBe('4/6/6');
    finish();
    basemap.finalizeState();
  });

  test('a tile cancelled while it waits for a slot leaves the queue, and loads when selected again', async () => {
    const {basemap, fetch, fetched, finish, tileset} = createBasemap();
    const view = Symbol('view');
    tileset.attachConsumer(view);
    select(tileset, 0, 0, 4);
    const busy = Array.from({length: 6}, (_, i) => tileset.getTile({x: 4 + i, y: 4, z: 4}, true));
    await vi.waitFor(() => expect(fetched()).toHaveLength(6));
    const index = {x: 8, y: 8, z: 4};
    const tile = tileset.getTile(index, true);
    const other = tileset.getTile({x: 9, y: 9, z: 4}, true);
    // The tileset cancels the load of a tile that waits for a slot, as a deselected tile.
    tileset.invalidateTile(tile);
    finish();
    await vi.waitFor(() => expect(fetched()).toContain('4/9/9'));
    finish();
    await vi.waitFor(() => expect(other.contentReady).toBe(true));
    await settle();
    expect(fetched()).not.toContain('4/8/8');
    expect(tile.contentReady).toBe(false);
    expect(tile.needsReload).toBe(true);
    expect(busy.every(busyTile => busyTile.contentReady)).toBe(true);

    tileset.updateConsumer(view, [tile], [tile]);
    expect(tileset.getTile(index, true)).toBe(tile);
    await vi.waitFor(() => expect(fetched()).toContain('4/8/8'));
    finish();
    await vi.waitFor(() => expect(tile.contentReady).toBe(true));
    expect(fetch).toHaveBeenCalledTimes(8);
    basemap.finalizeState();
  });

  test('a near tile kept only for coverage still waits for the far selected tiles', async () => {
    const {basemap, fetched, finish, tileset} = createBasemap();
    const view = Symbol('view');
    tileset.attachConsumer(view);
    select(tileset, 11.25, -11.1, 4);
    const busy = Array.from({length: 6}, (_, i) => tileset.getTile({x: i, y: 0, z: 4}, true));
    tileset.updateConsumer(view, busy, busy);
    await vi.waitFor(() => expect(fetched()).toHaveLength(6));
    // The coverage tile is at the view center. The selected tile is far from it.
    const near = tileset.getTile({x: 8, y: 8, z: 4}, true);
    const far = tileset.getTile({x: 15, y: 15, z: 4}, true);
    tileset.updateConsumer(view, [...busy, far], [...busy, far], {coverageTiles: new Map([[near, 0]])});
    finish();
    await vi.waitFor(() => expect(fetched()).toHaveLength(8));
    // The tileset's request rank comes first: the center order applies only within a rank.
    expect(fetched().slice(6)).toEqual(['4/15/15', '4/8/8']);
    finish();
    basemap.finalizeState();
  });

  test('zoomLoadDelay still holds loads; after the delay, the held tiles start center first', async () => {
    const {basemap, fetched, finish, tileset} = createBasemap(60);
    const view = Symbol('view');
    tileset.attachConsumer(view);
    select(tileset, 0, 0, 2);
    const ancestor = tileset.getTile({x: 0, y: 0, z: 1}, true);
    await vi.waitFor(() => expect(fetched()).toHaveLength(1));
    finish();
    await vi.waitFor(() => expect(ancestor.contentReady).toBe(true));
    // A zoom gesture, centered on tile 3/2/2, under the loaded tile.
    select(tileset, -67.5, 55.8, 3);
    select(tileset, -67.5, 55.8, 3.2);
    // Tiles outside the loaded ancestor load at once and take all request slots.
    const uncovered = [4, 5, 6, 7, 4, 5].map((x, i) => tileset.getTile({x, y: i < 4 ? 7 : 6, z: 3}, true));
    // Tiles under the loaded ancestor wait for the delay. They arrive far first.
    const held = [
      {x: 0, y: 0, z: 3},
      {x: 3, y: 0, z: 3},
      {x: 2, y: 2, z: 3},
      {x: 1, y: 1, z: 3}
    ].map(index => tileset.getTile(index, true));
    tileset.updateConsumer(view, [...uncovered, ...held], [...uncovered, ...held]);
    await settle();
    expect(fetched()).toHaveLength(7);
    // The held tiles wait for the delay and then for a slot.
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(fetched()).toHaveLength(7);
    finish();
    await vi.waitFor(() => expect(fetched()).toHaveLength(11));
    expect(fetched().slice(7)).toEqual(['3/2/2', '3/1/1', '3/3/0', '3/0/0']);
    finish();
    basemap.finalizeState();
  });
});
