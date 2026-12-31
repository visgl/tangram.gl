// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer, registerBasemapProtocol, unregisterBasemapProtocol} from '../src/index';
import {setFillWorkerEnabled} from '../src/fill-worker';
import {TileFeatures} from '../src/tile-features';
import {encodeBoxTile} from './fixtures/mvt-test-tile';
import {createStableFrameWait} from './stable-frame';

// A map view of one vector tile, decoded and filtered in the tile worker (see `TileTask`).

const SIZE = 256;
const VIEW = {longitude: 0, latitude: 0, zoom: 0, pitch: 0, bearing: 0};

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 2});

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  stableFrames.cancel();
  unregisterBasemapProtocol('tiletask');
  setFillWorkerEnabled(true);
});

const STYLE = {
  version: 8,
  sources: {shapes: {type: 'vector', tiles: ['tiletask://tiles/{z}/{x}/{y}.pbf'], maxzoom: 0}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'box',
      type: 'fill',
      source: 'shapes',
      'source-layer': 'shapes',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: {'fill-color': '#ff0000', 'fill-antialias': false}
    },
    {
      id: 'outline',
      type: 'line',
      source: 'shapes',
      'source-layer': 'shapes',
      paint: {'line-color': '#00ff00', 'line-width': 4}
    }
  ]
};

/** Serves the style and a tile with a box west of the meridian from memory. */
function registerTiles(): void {
  const tile = encodeBoxTile([-80, -40, -10, 40]);
  registerBasemapProtocol('tiletask', async ({url}) => {
    if (url.endsWith('.pbf')) {
      return {data: tile.slice()};
    }
    throw new Error(`Not found: ${url}`);
  });
}

function createDeck(layer: BasemapLayer): void {
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    views: new MapView({id: 'map'}),
    viewState: VIEW as any,
    layers: [layer],
    ...stableFrames.deckProps,
    onError: error => {
      throw error;
    }
  });
}

function settledFrame(): Promise<ImageData> {
  return stableFrames.waitForStableFrame({
    frames: 10,
    isSame: (a, b) => a.data.every((value, i) => value === b.data[i]),
    timeout: 30_000
  });
}

/** The contents of the loaded tiles of the basemap's vector source. */
function getTileContents(): unknown[] {
  const basemap = (deck as any).layerManager.getLayers().find((layer: any) => layer.id === 'basemap');
  return [...basemap.state.tilesets.values()].flatMap((tileset: any) =>
    tileset.visibleTiles.filter((tile: any) => tile.contentReady).map((tile: any) => tile.content)
  );
}

/** Draws the basemap until it is settled; returns its image, tile contents, pick and query. */
async function drawBasemap(props: Record<string, unknown> = {}) {
  registerTiles();
  const layer = new BasemapLayer({id: 'basemap', style: STYLE as any, pickable: true, ...props});
  createDeck(layer);
  const image = await settledFrame();
  const [x, y] = deck!.getViewports()[0].project([-45, 0]);
  const picked = deck!.pickObject({x, y});
  const basemap = (deck as any).layerManager.getLayers().find((l: any) => l.id === 'basemap');
  const queried = basemap.querySourceFeatures('shapes', {sourceLayer: 'shapes'});
  return {image, contents: getTileContents(), picked, queried};
}

function getPixel(image: ImageData, longitude: number, latitude: number): number[] {
  const [x, y] = deck!.getViewports()[0].project([longitude, latitude]);
  const i = (Math.round(y) * SIZE + Math.round(x)) * 4;
  return [...image.data.slice(i, i + 3)];
}

/** Decodes tiles on the main thread. Its default is a worker that loaders.gl loads from a CDN. */
const MAIN_THREAD_DECODER = {loadOptions: {core: {worker: false}}};

describe('vector tiles of a map view in the tile worker', () => {
  test('draw, pick and query as tiles decoded on the main thread', async () => {
    const worker = await drawBasemap();
    // The tile worker made the tile's content.
    expect(worker.contents).toHaveLength(1);
    expect(worker.contents[0]).toBeInstanceOf(TileFeatures);
    expect(getPixel(worker.image, -45, 0)).toEqual([255, 0, 0]);
    expect(worker.picked?.object?.properties).toEqual({layerName: 'shapes'});
    expect(worker.queried).toHaveLength(1);
    deck!.finalize();
    deck = null;
    unregisterBasemapProtocol('tiletask');

    setFillWorkerEnabled(false);
    const mainThread = await drawBasemap(MAIN_THREAD_DECODER);
    expect(Array.isArray(mainThread.contents[0])).toBe(true);
    // The same pixels, picked feature and query result.
    const changed = worker.image.data.filter((value, i) => value !== mainThread.image.data[i]).length;
    expect(changed).toBe(0);
    expect(worker.picked?.object).toEqual(mainThread.picked?.object);
    expect(worker.queried).toEqual(mainThread.queried);
  }, 90_000);

  test('draw rounded corners as tiles of the main thread', async () => {
    const [background, box] = STYLE.layers;
    // With an outline, a layer for picking also has the polygons.
    const paint = {'fill-color': '#ff0000', 'fill-rounded-corner-distance': 2_000_000};
    const style = {...STYLE, layers: [background, {...box, paint}]};
    const worker = await drawBasemap({style});
    const [content] = worker.contents as any[];
    // The worker made the arcs, and not the triangles of the sharp corners.
    expect(content.parts[0].result.corners).toMatchObject([{distance: 2_000_000}]);
    expect(content.parts[0].result.fills).toBeNull();
    const fills = (deck as any).layerManager.getLayers().filter((layer: any) => layer.id.endsWith('polygons-fill'));
    expect(fills.length).toBeGreaterThan(0);
    // The triangles of the worker: deck.gl does not make them again.
    expect(fills.every((layer: any) => layer.props._normalize === false)).toBe(true);
    expect(getPixel(worker.image, -45, 0)).toEqual([255, 0, 0]);
    expect(getPixel(worker.image, -78, 39)).toEqual([0, 0, 0]);
    expect(worker.picked?.object?.geometry.coordinates[0]).toHaveLength(5);
    deck!.finalize();
    deck = null;
    unregisterBasemapProtocol('tiletask');

    setFillWorkerEnabled(false);
    const mainThread = await drawBasemap({style, ...MAIN_THREAD_DECODER});
    expect(Array.isArray(mainThread.contents[0])).toBe(true);
    const changed = worker.image.data.filter((value, i) => value !== mainThread.image.data[i]).length;
    expect(changed).toBe(0);
  }, 90_000);

  test('give arrays of features to an app that reads tile content', async () => {
    const loaded: unknown[] = [];
    const {contents, image} = await drawBasemap({
      ...MAIN_THREAD_DECODER,
      onTileLoad: (tile: any) => loaded.push(tile.content)
    });
    expect(Array.isArray(contents[0])).toBe(true);
    expect(loaded.length).toBeGreaterThan(0);
    expect(loaded.every(content => Array.isArray(content))).toBe(true);
    expect(getPixel(image, -45, 0)).toEqual([255, 0, 0]);
  }, 60_000);
});
