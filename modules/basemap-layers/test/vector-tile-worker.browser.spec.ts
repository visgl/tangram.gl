// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  Deck,
  MapView,
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import {parse} from '@loaders.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {setFillWorkerEnabled} from '../src/fill-worker';
import {BasemapLayer, getBasemapLayers} from '../src/index';
import {encodeBoxTile} from './fixtures/mvt-test-tile';
import {createStableFrameWait} from './stable-frame';

// loaders.gl decodes vector tiles in a worker that it loads from unpkg.com. An app without access to
// that host, or with a content security policy, then has no tiles. In each kind of view, the tiles
// must decode in a worker of this package, or on the main thread.

const SIZE = 128;
const CENTER = [10, 45];
const BOX: [number, number, number, number] = [0, 35, 20, 55];
const TILE_URL = 'https://tiles.test/{z}/{x}/{y}.pbf';

/** loaders.gl's own MVT worker, from `node_modules`, as an app can host it. */
const APP_WORKER_URL = new URL(
  '../../../node_modules/@loaders.gl/tiles/dist/mvt-worker.js',
  import.meta.url
).href;

const STYLE = {
  version: 8,
  sources: {shapes: {type: 'vector', tiles: [TILE_URL], maxzoom: 0}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'box',
      type: 'fill',
      source: 'shapes',
      'source-layer': 'shapes',
      paint: {'fill-color': '#ff0000', 'fill-antialias': false}
    }
  ]
};

const MAP = {view: new MapView({id: 'view'}), viewState: {longitude: CENTER[0], latitude: CENTER[1], zoom: 1}};
const GLOBE = {
  view: new GlobeView({id: 'view', resolution: 36}),
  viewState: {longitude: CENTER[0], latitude: CENTER[1], zoom: 1}
};
const PROJECTED = {
  view: new CustomProjectionView({id: 'view', crs: 'EPSG:32632'}),
  viewState: {center: [CENTER[0], CENTER[1], 0], zoom: 1}
};

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 2});

/** The scripts of the workers that got data, and those of another host, which do not start. */
let workerScripts: string[] = [];
let foreignScripts: string[] = [];

/** The text at a `blob:` URL. */
function readBlobUrl(url: string): string {
  const request = new XMLHttpRequest();
  request.open('GET', url, false);
  request.send();
  return request.responseText;
}

/**
 * Records the script of each worker that gets data, and stops each worker that loads a script from
 * another host. The tile workers of this package stay for the later tests.
 */
function watchWorkers(): void {
  const NativeWorker = globalThis.Worker;
  vi.stubGlobal(
    'Worker',
    class extends NativeWorker {
      readonly script: string;

      constructor(url: string | URL, options?: WorkerOptions) {
        // loaders.gl starts a worker of another host with a `blob:` URL that imports the script.
        const script = String(url).startsWith('blob:') ? readBlobUrl(String(url)) : String(url);
        const foreign = (script.match(/https?:\/\/[^'"\s)]+/g) ?? []).filter(
          match => new URL(match).origin !== location.origin
        );
        if (foreign.length > 0) {
          foreignScripts.push(...foreign);
          throw new Error(`A worker loads a script of another host: ${foreign.join(', ')}`);
        }
        super(url, options);
        this.script = script;
      }

      override postMessage(message: any, transfer: any = []): void {
        // The bytes of a tile move to the worker. The message that starts a task moves nothing.
        if (transfer.length > 0) {
          workerScripts.push(this.script);
        }
        super.postMessage(message, transfer);
      }
    }
  );
}

/** Whether the tile worker of this package got a tile. */
function hasTileWorkerTask(): boolean {
  return workerScripts.some(script => script.includes('/tile-task-worker'));
}

beforeEach(watchWorkers);

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  stableFrames.cancel();
  vi.unstubAllGlobals();
  setFillWorkerEnabled(true);
  workerScripts = [];
  foreignScripts = [];
});

/** Serves the tile from memory, as a response of the network. */
async function fetchTile(url: string): Promise<Response> {
  if (url !== 'https://tiles.test/0/0/0.pbf') {
    throw new Error(`Not found: ${url}`);
  }
  return new Response(encodeBoxTile(BOX).slice().buffer);
}

/** The features of the tile, as loaders.gl decodes them on the main thread. */
async function decodeTile(): Promise<any[]> {
  const table: any = await parse(encodeBoxTile(BOX).slice().buffer, MVTLoader, {
    core: {worker: false},
    mvt: {shape: 'geojson-table', coordinates: 'local', tileIndex: {x: 0, y: 0, z: 0}}
  } as any);
  return table.features;
}

/** Draws layers until the frame is settled; gives its image and the feature picked at the center. */
async function draw(
  {view, viewState}: {view: any; viewState: any},
  layers: unknown[]
): Promise<{image: ImageData; picked: any}> {
  deck?.finalize();
  parent?.remove();
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    views: view,
    viewState,
    layers: layers as any,
    ...stableFrames.deckProps,
    // A tile that fails to load leaves the frame without the box.
    onError: () => {}
  });
  const image = await stableFrames.waitForStableFrame({
    frames: 10,
    isSame: (a, b) => a.data.every((value, i) => value === b.data[i]),
    timeout: 30_000
  });
  return {image, picked: deck.pickObject({x: SIZE / 2, y: SIZE / 2})};
}

function createBasemap(props: Record<string, unknown> = {}): BasemapLayer {
  const loadOptions = {fetch: fetchTile, ...(props.loadOptions as object)};
  return new BasemapLayer({id: 'basemap', style: STYLE as any, pickable: true, ...props, loadOptions} as any);
}

/** The contents of the tiles that the basemap loaded. */
function getTileContents(): any[] {
  const basemap = (deck as any).layerManager.getLayers().find((layer: any) => layer.id === 'basemap');
  return [...basemap.state.tilesets.values()].flatMap((tileset: any) =>
    tileset.visibleTiles.filter((tile: any) => tile.contentReady).map((tile: any) => tile.content)
  );
}

function getCenterPixel({data}: ImageData): number[] {
  const offset = ((SIZE / 2) * SIZE + SIZE / 2) * 4;
  return [...data.slice(offset, offset + 3)];
}

/** Counts the bytes that are different in two images. */
function countChanged(a: ImageData, b: ImageData): number {
  return a.data.filter((value, i) => value !== b.data[i]).length;
}

const MAIN_THREAD = {loadOptions: {core: {worker: false}}};

describe('the vector tiles of a basemap decode without a worker of another host', () => {
  test.each([
    ['on a globe', GLOBE, {}],
    ['in a projected view', PROJECTED, {}],
    ['on a map whose app reads the tiles', MAP, {onTileLoad: () => {}}],
    ['on a map whose app reads the tiles of the view', MAP, {onViewportLoad: () => {}}]
  ])('%s', async (_, view, props) => {
    const {image, picked} = await draw(view, [createBasemap(props)]);
    expect(foreignScripts).toEqual([]);
    expect(hasTileWorkerTask()).toBe(true);
    expect(getCenterPixel(image)).toEqual([255, 0, 0]);
    // The app and the layers get the features that loaders.gl decodes.
    expect(getTileContents()).toEqual([await decodeTile()]);
    expect(picked.object).toMatchObject({id: 1, properties: {layerName: 'shapes'}});

    workerScripts = [];
    const mainThread = await draw(view, [createBasemap({...props, ...MAIN_THREAD})]);
    expect(foreignScripts).toEqual([]);
    expect(hasTileWorkerTask()).toBe(false);
    expect(countChanged(image, mainThread.image)).toBe(0);
    expect(mainThread.picked.object).toEqual(picked.object);
  }, 60_000);

  test('on a map where no worker of the package can start', async () => {
    setFillWorkerEnabled(false);
    const {image} = await draw(MAP, [createBasemap()]);
    expect(foreignScripts).toEqual([]);
    expect(workerScripts).toEqual([]);
    expect(getCenterPixel(image)).toEqual([255, 0, 0]);
    expect(getTileContents()).toEqual([await decodeTile()]);
  }, 60_000);

  test('in the layers of getBasemapLayers', async () => {
    const layers = getBasemapLayers({
      styleDefinition: STYLE as any,
      zoom: 1,
      mode: 'globe',
      loadOptions: {fetch: fetchTile}
    } as any);
    const {image} = await draw(GLOBE, [layers]);
    expect(foreignScripts).toEqual([]);
    expect(hasTileWorkerTask()).toBe(true);
    expect(getCenterPixel(image)).toEqual([255, 0, 0]);
  }, 60_000);
});

test('the vector tiles decode in the worker of the app that `mvt.workerUrl` names', async () => {
  for (const view of [GLOBE, MAP]) {
    workerScripts = [];
    const {image} = await draw(view, [
      createBasemap({loadOptions: {mvt: {workerUrl: APP_WORKER_URL}}})
    ]);
    expect(workerScripts).toContain(APP_WORKER_URL);
    expect(hasTileWorkerTask()).toBe(false);
    expect(getCenterPixel(image)).toEqual([255, 0, 0]);
    expect(getTileContents()).toEqual([await decodeTile()]);
  }
  expect(foreignScripts).toEqual([]);
}, 60_000);

test.each([
  ['on a map', MAP],
  ['on a globe', GLOBE],
  ['in a projected view', PROJECTED]
])('the tile worker cuts the missing tiles of a sparse source %s', async (_, {view, viewState}) => {
  const scene = {view, viewState: {...viewState, zoom: 3}};
  const slices: any[] = [];
  // The workers that an earlier test started have another subclass (see `watchWorkers`).
  const workerPrototype = Object.getPrototypeOf(globalThis.Worker.prototype);
  const {postMessage} = workerPrototype;
  const spy = vi.spyOn(workerPrototype, 'postMessage').mockImplementation(function (
    this: Worker,
    message: any,
    transfer: any
  ) {
    const find = (value: any): any =>
      value && typeof value === 'object' && !ArrayBuffer.isView(value)
        ? (value.slice?.target ? value.slice : Object.values(value).map(find).find(Boolean))
        : undefined;
    const slice = find(message);
    if (slice) {
      slices.push(slice);
    }
    return postMessage.call(this, message, transfer);
  });
  const style = {...STYLE, sources: {shapes: {type: 'vector', tiles: [TILE_URL], sparse: true}}};
  const fetchSparseTile = async (url: string) =>
    url === 'https://tiles.test/0/0/0.pbf' ? await fetchTile(url) : new Response('', {status: 404});
  const loadOptions = {fetch: fetchSparseTile};
  try {
    const {image, picked} = await draw(scene, [createBasemap({style, loadOptions})]);
    expect(getCenterPixel(image)).toEqual([255, 0, 0]);
    expect(picked.object).toMatchObject({id: 1, properties: {layerName: 'shapes'}});
    expect(slices.length).toBeGreaterThan(0);
    expect(slices.every(({ancestor}) => ancestor.z === 0)).toBe(true);
    const {length} = slices;
    const options = {fetch: fetchSparseTile, core: {worker: false}};
    const mainThread = await draw(scene, [createBasemap({style, loadOptions: options})]);
    expect(slices).toHaveLength(length);
    expect(countChanged(image, mainThread.image)).toBe(0);
  } finally {
    spy.mockRestore();
  }
}, 60_000);
