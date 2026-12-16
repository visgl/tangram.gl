// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test, vi} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {BasemapLayer} from '../src/basemap-layer';
import type {TileIndex} from '../src/tile-center-priority';
import {TileResultQueue, type TileResultQueueTile} from '../src/tile-result-queue';

const id = ({x, y, z}: TileIndex) => `${z}/${x}/${y}`;

/** A row of tiles at zoom 4 whose priority is the distance from tile x = 0. */
const tile = (x: number): TileResultQueueTile & {signal?: AbortSignal} => ({
  id: id({x, y: 0, z: 4}),
  index: {x, y: 0, z: 4},
  isLoading: true
});

/** A queue whose steps run when the test calls `step`, with a clock that the test sets. */
function createQueue(visible: TileResultQueueTile[], maxHoldMs = 500) {
  let time = 0;
  const steps: (() => void)[] = [];
  const handedOver: string[] = [];
  const dropped: string[] = [];
  const queue = new TileResultQueue({
    getPriority: index => index.x,
    getVisibleTiles: () => visible,
    maxHoldMs,
    requestStep: run => steps.push(run),
    now: () => time
  });
  // A tile whose result was handed over or dropped no longer loads, as in its tileset.
  const add = (entry: TileResultQueueTile & {signal?: AbortSignal}) =>
    queue.wait(entry).then(handOver => {
      (handOver ? handedOver : dropped).push(entry.id);
      const shown = visible.find(other => other.id === entry.id);
      if (shown) {
        shown.isLoading = false;
      }
    });
  /** Runs the step that is due, and lets the resolved results report. */
  const step = async () => {
    const run = steps.shift();
    run?.();
    await Promise.resolve();
    await Promise.resolve();
    return Boolean(run);
  };
  return {
    queue,
    add,
    step,
    handedOver,
    dropped,
    setTime: (ms: number) => {
      time = ms;
    }
  };
}

describe('TileResultQueue', () => {
  test('hands the nearest result over alone, then the others in the next step', async () => {
    const tiles = [0, 1, 2, 3].map(tile);
    const {add, step, handedOver} = createQueue(tiles);
    for (const x of [3, 1, 2, 0]) {
      add(tiles[x]);
    }
    await step();
    expect(handedOver).toEqual(['4/0/0']);
    await step();
    expect(handedOver).toEqual(['4/0/0', '4/3/0', '4/1/0', '4/2/0']);
    expect(await step()).toBe(false);
  });

  test('waits for a nearer tile that still loads, for at most the hold time', async () => {
    const tiles = [0, 1, 2].map(tile);
    const {add, step, handedOver, setTime} = createQueue(tiles, 500);
    add(tiles[2]);
    add(tiles[1]);
    await step();
    // Tile 0 is nearer the view center and still loads.
    expect(handedOver).toEqual([]);
    setTime(200);
    add(tiles[0]);
    await step();
    expect(handedOver).toEqual(['4/0/0']);
    await step();
    expect(handedOver).toEqual(['4/0/0', '4/2/0', '4/1/0']);
  });

  test('no result waits past the hold time: a slow center tile does not keep the others', async () => {
    const tiles = [0, 1, 2, 3, 4].map(tile);
    const {add, step, handedOver, setTime} = createQueue(tiles, 500);
    add(tiles[3]);
    add(tiles[2]);
    add(tiles[1]);
    for (const time of [0, 100, 300, 499]) {
      setTime(time);
      await step();
      expect(handedOver).toEqual([]);
    }
    setTime(500);
    await step();
    expect(handedOver).toEqual(['4/1/0']);
    // In the same burst, a later result does not wait again for tile 0.
    add(tiles[4]);
    await step();
    expect(handedOver).toEqual(['4/1/0', '4/3/0', '4/2/0']);
    await step();
    expect(handedOver).toEqual(['4/1/0', '4/3/0', '4/2/0', '4/4/0']);
  });

  test('no starvation: nearer results that keep coming do not keep a far result waiting', async () => {
    const tiles = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(tile);
    const {add, step, handedOver} = createQueue(tiles, 0);
    add(tiles[9]);
    add(tiles[8]);
    await step();
    expect(handedOver).toEqual(['4/8/0']);
    // A nearer result comes in each step. The far result goes in the step after it was passed over.
    add(tiles[1]);
    await step();
    expect(handedOver).toEqual(['4/8/0', '4/9/0', '4/1/0']);
    for (const x of [7, 6, 0]) {
      add(tiles[x]);
    }
    await step();
    await step();
    expect(handedOver.slice(3)).toEqual(['4/0/0', '4/7/0', '4/6/0']);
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
    // Tile 3 left the view: it is handed over at once. Tile 2 is the nearest of the others.
    expect(handedOver).toEqual(['4/3/0', '4/2/0']);
    expect(queue.size).toBe(0);
    // A result of a tile cancelled before it waits is dropped at once.
    await add({...tiles[1], signal: controller.signal});
    expect(dropped).toEqual(['4/0/0', '4/1/0']);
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
