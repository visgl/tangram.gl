// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {BasemapLayer} from '../src/basemap-layer';
import type {TileIndex} from '../src/tile-center-priority';
import {TileResultQueue, type TileResultQueueTile} from '../src/tile-result-queue';

const id = ({x, y, z}: TileIndex) => `${z}/${x}/${y}`;

/** A row of tiles at zoom 4 whose priority is the distance from the view center tile (x = 0 at first). */
const tile = (x: number): TileResultQueueTile & {signal?: AbortSignal} => ({
  id: id({x, y: 0, z: 4}),
  index: {x, y: 0, z: 4},
  isLoading: true
});

/** A queue whose steps run when the test calls `step`, with a clock and a view that the test sets. */
function createQueue(initialVisible: TileResultQueueTile[], maxHoldMs = 500) {
  let time = 0;
  let center = 0;
  let visible = initialVisible;
  const steps: (() => void)[] = [];
  const handedOver: string[] = [];
  const dropped: string[] = [];
  /** The tiles that each step handed over, one array per step that handed over a result. */
  const groups: string[][] = [];
  let group: string[] | null = null;
  const queue = new TileResultQueue({
    getPriority: index => Math.abs(index.x - center),
    getVisibleTiles: () => visible,
    maxHoldMs,
    requestStep: run => steps.push(run),
    now: () => time
  });
  // A tile whose result was handed over or dropped no longer loads, as in its tileset.
  const add = (entry: TileResultQueueTile & {signal?: AbortSignal}) => {
    entry.isLoading = true;
    return queue.wait(entry).then(handOver => {
      (handOver ? handedOver : dropped).push(entry.id);
      if (handOver) {
        group ??= [];
        group.push(entry.id);
      }
      entry.isLoading = false;
    });
  };
  /** Runs the step that is due, and lets the resolved results report. */
  const step = async () => {
    const run = steps.shift();
    group = null;
    run?.();
    await Promise.resolve();
    await Promise.resolve();
    if (group) {
      groups.push(group);
    }
    return Boolean(run);
  };
  return {
    queue,
    add,
    step,
    handedOver,
    dropped,
    groups,
    setTime: (ms: number) => {
      time = ms;
    },
    /** Moves the view: a new center tile and new visible tiles. */
    setView: (x: number, tiles: TileResultQueueTile[]) => {
      center = x;
      visible = tiles;
    }
  };
}

describe('TileResultQueue', () => {
  test('hands the nearest result over alone, then the others together in the next step', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const {add, step, groups} = createQueue(tiles);
    for (const x of [3, 1, 2, 0]) {
      add(tiles[x]);
    }
    await step();
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/3/0', '4/1/0', '4/2/0']]);
    expect(await step()).toBe(false);
  });

  test('one result alone per view load: the results that come during a long frame go together', async () => {
    const tiles = [0, 1, 2, 3, 4].map(tile);
    const {add, step, groups} = createQueue(tiles);
    add(tiles[0]);
    await step();
    // The frame that builds tile 0 is long. Tiles 2 and 1 end in it, after the step: no step passed
    // over them, and they go together.
    add(tiles[2]);
    add(tiles[1]);
    await step();
    add(tiles[4]);
    add(tiles[3]);
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/2/0', '4/1/0'], ['4/4/0', '4/3/0']]);
    expect(await step()).toBe(false);
  });

  test('a fast device: each step hands over the nearest results that fit in one frame', async () => {
    const tiles = [0, 1, 2, 3, 4, 5, 6, 7].map(tile);
    const {add, step, groups, setTime} = createQueue(tiles);
    for (const x of [7, 5, 3, 1, 6, 4, 2, 0]) {
      add(tiles[x]);
    }
    await step();
    // The frame of tile 0 took 40 ms: only one tile fits in the next one.
    setTime(40);
    await step();
    // The frame of tile 1 took 20 ms: two tiles fit.
    setTime(60);
    await step();
    // The frame of two tiles took 30 ms: three tiles fit.
    setTime(90);
    await step();
    setTime(120);
    await step();
    expect(groups).toEqual([
      ['4/0/0'],
      ['4/1/0'],
      ['4/2/0', '4/3/0'],
      ['4/4/0', '4/5/0', '4/6/0'],
      ['4/7/0']
    ]);
    expect(await step()).toBe(false);
  });

  test('a fast device: the results that come after the center tile was alone also fit in one frame', async () => {
    const tiles = [0, 1, 2, 3, 4, 5].map(tile);
    const {add, step, groups, setTime} = createQueue(tiles);
    // The center tile ends first: no other result waits when it is handed over.
    add(tiles[0]);
    await step();
    // The others end during its frame, which took 20 ms: two tiles fit in the next one.
    for (const x of [5, 3, 1, 4, 2]) {
      add(tiles[x]);
    }
    setTime(20);
    await step();
    setTime(60);
    await step();
    setTime(100);
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/1/0', '4/2/0'], ['4/3/0', '4/4/0'], ['4/5/0']]);
    expect(await step()).toBe(false);
  });

  test('the wait for a later result is not part of the time of the tiles before it', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const {add, step, groups, setTime} = createQueue(tiles);
    add(tiles[0]);
    await step();
    // The frame of tile 0 took 25 ms. No result waits then, and the next ones come much later.
    setTime(25);
    expect(await step()).toBe(true);
    expect(await step()).toBe(false);
    setTime(900);
    for (const x of [1, 2, 3]) {
      add(tiles[x]);
    }
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/1/0', '4/2/0']]);
  });

  test('a slow device: all waiting results go together after the first one', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const {add, step, groups, setTime} = createQueue(tiles);
    tiles.forEach(add);
    await step();
    setTime(2400);
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/1/0', '4/2/0', '4/3/0']]);
    expect(await step()).toBe(false);
  });

  test('a result that no view shows any more does not wait for its frame', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const {add, step, groups, setTime, setView} = createQueue(tiles);
    tiles.forEach(add);
    await step();
    setTime(40);
    setView(3, [tiles[3]]);
    await step();
    expect(groups.map(group => group.length)).toEqual([1, 3]);
    expect(await step()).toBe(false);
  });

  test('the view load goes on while a visible tile loads, also when the queue is empty', async () => {
    const tiles = [0, 1, 2].map(tile);
    const {add, step, groups} = createQueue(tiles);
    add(tiles[0]);
    await step();
    add(tiles[1]);
    await step();
    // The queue is empty, but tile 2 still loads: its result is part of the same view load.
    add(tiles[2]);
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/1/0'], ['4/2/0']]);
  });

  test('a new view load after the last one ended starts with one result alone again', async () => {
    const tiles = [0, 1].map(tile);
    const {add, step, groups} = createQueue(tiles);
    add(tiles[1]);
    add(tiles[0]);
    await step();
    await step();
    // No visible tile loads: the view load ended. The tiles load again (for example a new style).
    add(tiles[1]);
    add(tiles[0]);
    await step();
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/1/0'], ['4/0/0'], ['4/1/0']]);
  });

  test('a view change in a view load starts a new view load: its center result goes alone', async () => {
    const tiles = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(tile);
    const {add, step, groups, setView} = createQueue(tiles.slice(0, 3));
    add(tiles[0]);
    await step();
    // The view moves to tile 8 while tiles 1 and 2 load. Tiles 7, 8 and 9 load for the new view.
    setView(8, [tiles[1], tiles[2], tiles[7], tiles[8], tiles[9]]);
    add(tiles[2]);
    add(tiles[8]);
    add(tiles[9]);
    await step();
    await step();
    add(tiles[1]);
    add(tiles[7]);
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/8/0'], ['4/2/0', '4/9/0'], ['4/1/0', '4/7/0']]);
  });

  test('a center result that comes after the first handover goes with the other results', async () => {
    const tiles = [0, 1, 2, 3, 4].map(tile);
    const {add, step, groups, handedOver, setTime} = createQueue(tiles, 500);
    add(tiles[3]);
    add(tiles[1]);
    add(tiles[2]);
    for (const time of [0, 100, 300, 499]) {
      setTime(time);
      await step();
      expect(handedOver).toEqual([]);
    }
    // The hold ended while tile 0 still loads: the waiting results go together.
    setTime(500);
    await step();
    // Tile 0 can no longer draw first. A frame alone for it would only add a frame.
    add(tiles[4]);
    add(tiles[0]);
    await step();
    expect(groups).toEqual([
      ['4/3/0', '4/1/0', '4/2/0'],
      ['4/4/0', '4/0/0']
    ]);
    expect(await step()).toBe(false);
  });

  test('waits for a nearer tile that still loads, for at most the hold time', async () => {
    const tiles = [0, 1, 2].map(tile);
    const {add, step, groups, handedOver, setTime} = createQueue(tiles, 500);
    add(tiles[2]);
    add(tiles[1]);
    await step();
    // Tile 0 is nearer the view center and still loads.
    expect(handedOver).toEqual([]);
    setTime(200);
    add(tiles[0]);
    await step();
    await step();
    expect(groups).toEqual([['4/0/0'], ['4/2/0', '4/1/0']]);
  });

  test('a slow device: waits longer for a nearer tile, for at most 2 s', async () => {
    const tiles = [0, 1, 2, 3, 4].map(tile);
    const {add, step, groups, setTime, setView} = createQueue([tiles[3], tiles[4]], 500);
    add(tiles[3]);
    add(tiles[4]);
    await step();
    // The frame of tile 3 took 3 s.
    setTime(3000);
    await step();
    expect(groups).toEqual([['4/3/0'], ['4/4/0']]);

    setView(0, [tiles[0], tiles[1], tiles[2]]);
    add(tiles[1]);
    add(tiles[2]);
    await step();
    setTime(4900);
    await step();
    // Tile 0 still loads: with the hold of a fast device, the others would go now.
    expect(groups).toHaveLength(2);
    add(tiles[0]);
    await step();
    // Its frame took 3 s.
    setTime(7900);
    await step();
    expect(groups.slice(2)).toEqual([['4/0/0'], ['4/1/0', '4/2/0']]);

    setTime(20000);
    tiles[0].isLoading = true;
    add(tiles[1]);
    setTime(21900);
    await step();
    expect(groups).toHaveLength(4);
    setTime(22000);
    await step();
    expect(groups[4], 'the longest hold').toEqual(['4/1/0']);
  });

  test('an empty queue: a step hands over nothing and asks for no other step', async () => {
    const tiles = [0, 1].map(tile);
    const {add, step, queue, groups} = createQueue(tiles);
    expect(await step()).toBe(false);
    queue.step();
    expect(queue.size).toBe(0);
    add(tiles[0]);
    await step();
    expect(groups).toEqual([['4/0/0']]);
    // Tile 1 still loads: one more step measures the frame of tile 0.
    expect(await step()).toBe(true);
    expect(groups).toHaveLength(1);
    expect(await step()).toBe(false);
  });

  test('drops a result whose tile was cancelled, and hands over one that no view shows', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const visible = tiles.slice(0, 3);
    const {add, step, handedOver, dropped, queue} = createQueue(visible, 0);
    const controller = new AbortController();
    add({...tiles[0], signal: controller.signal});
    add(tiles[3]);
    add(tiles[2]);
    controller.abort();
    await step();
    expect(dropped).toEqual(['4/0/0']);
    // Tile 3 left the view: it is handed over at once. Tile 1 still loads and is nearer than tile 2,
    // so tile 2 does not take the frame alone (the hold is 0).
    expect(handedOver).toEqual(['4/3/0', '4/2/0']);
    expect(queue.size).toBe(0);
    // A result of a tile cancelled before it waits is dropped at once.
    await add({...tiles[1], signal: controller.signal});
    expect(dropped).toEqual(['4/0/0', '4/1/0']);
  });

  test('a stale center result is dropped: the nearest tile that still loads takes the frame alone', async () => {
    const tiles = [0, 1, 2].map(tile);
    const {add, step, groups, dropped} = createQueue(tiles);
    const controller = new AbortController();
    const center = {...tiles[0], signal: controller.signal};
    add(center);
    add(tiles[2]);
    controller.abort();
    // The view still shows tile 0, but its load was cancelled: it no longer loads.
    tiles[0].isLoading = false;
    await step();
    // Tile 1 still loads and is now the nearest: tile 2 waits for it.
    expect(dropped).toEqual(['4/0/0']);
    expect(groups).toEqual([]);
    add(tiles[1]);
    await step();
    await step();
    expect(groups).toEqual([['4/1/0'], ['4/2/0']]);
  });
});

const style: any = {
  version: 8,
  sources: {tiles: {type: 'vector', maxzoom: 14, tiles: ['https://example.com/{z}/{x}/{y}.pbf']}},
  layers: [{id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'}]
};

describe('BasemapLayer tile results', () => {
  test('a shown tile that ends after the others is handed to the tileset first', async () => {
    const responses = new Map<string, () => void>();
    const fetch = vi.fn(
      (url: string) =>
        new Promise<unknown[]>(resolve => responses.set(String(url).match(/(\d+\/\d+\/\d+)\.pbf/)![1], () => resolve([])))
    );
    const basemap = new BasemapLayer({id: 'test', style, fetch} as any);
    basemap.initializeState();
    basemap.state.resolvedStyle = style;
    basemap.context = {viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})} as any;
    const [layer]: any[] = basemap.renderLayers();
    const tileset = layer.props.data;
    const loaded: string[] = [];
    tileset.subscribe({onTileLoad: (header: any) => loaded.push(id(header.index))});
    const view = Symbol('view');
    tileset.attachConsumer(view);
    // The view center is the center of tile 2/1/1.
    tileset.getTileIndices({
      viewState: new WebMercatorViewport({width: 64, height: 64, longitude: -45, latitude: 40.98, zoom: 2}),
      maxZoom: 14,
      minZoom: 0
    });
    const tiles = [
      {x: 0, y: 0, z: 2},
      {x: 2, y: 2, z: 2},
      {x: 1, y: 1, z: 2}
    ].map(index => tileset.getTile(index, true));
    tileset.updateConsumer(view, tiles, tiles);
    await vi.waitFor(() => expect(responses.size).toBe(3));
    // The far tiles end first; the center tile ends shortly after them.
    responses.get('2/0/0')!();
    responses.get('2/2/2')!();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(loaded).toEqual([]);
    responses.get('2/1/1')!();
    await vi.waitFor(() => expect(loaded).toHaveLength(3));
    expect(loaded[0]).toBe('2/1/1');
    basemap.finalizeState();
  });
});
