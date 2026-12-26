// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';

// A change of the `globalState` prop draws the style layers that read `["global-state", ...]`
// again from the loaded tiles, as MapLibre GL JS's `setGlobalStateProperty` draws them.

const WIDTH = 256;
const HEIGHT = 128;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
let onFrame: ((image: ImageData) => void) | null = null;

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  onFrame = null;
});

/** The square of a tile from x0 to x1, in tile-local coordinates. */
function halfTile(x0: number, x1: number): number[][][] {
  return [
    [
      [x0, 0],
      [x1, 0],
      [x1, 1],
      [x0, 1],
      [x0, 0]
    ]
  ];
}

/** The `fetch` of the tiles: the left half of each tile is water and the right half is land. */
function createTileFetch(tileRequests: string[]) {
  return async (url: string) => {
    tileRequests.push(url);
    return [
      {layerName: 'water', coordinates: halfTile(0, 0.5)},
      {layerName: 'land', coordinates: halfTile(0.5, 1)}
    ].map(({layerName, coordinates}) => ({
      type: 'Feature',
      properties: {layerName, kind: layerName},
      geometry: {type: 'Polygon', coordinates}
    }));
  };
}

/** The water's color and whether the land is drawn come from the global state. */
const STYLE = {
  version: 8,
  state: {water: {default: '#ff0000'}, showLand: {default: false}},
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {
      id: 'water',
      type: 'fill',
      source: 'tiles',
      'source-layer': 'water',
      paint: {'fill-color': ['to-color', ['global-state', 'water']]}
    },
    {
      id: 'land',
      type: 'fill',
      source: 'tiles',
      'source-layer': 'land',
      filter: ['==', ['global-state', 'showLand'], true],
      paint: {'fill-color': '#00a000'}
    }
  ]
};

const VIEW = {longitude: 0, latitude: 0, zoom: 1, pitch: 0, bearing: 0};

/**
 * The water's color is data-driven and reads the global state, and no filter reads it: the tile
 * features of the water are the same array before and after a change.
 */
const DATA_DRIVEN_STYLE = {
  version: 8,
  state: {water: {default: '#ff0000'}},
  sources: STYLE.sources,
  layers: [
    STYLE.layers[0],
    {
      id: 'water',
      type: 'fill',
      source: 'tiles',
      'source-layer': 'water',
      paint: {
        'fill-color': ['case', ['has', 'kind'], ['to-color', ['global-state', 'water']], '#000000']
      }
    }
  ]
};

function createLayer(
  globalState: Record<string, unknown> | null,
  fetch: unknown,
  style: unknown = STYLE
): BasemapLayer {
  return new BasemapLayer({id: 'basemap', style, globalState, fetch} as any);
}

function createDeck(layer: BasemapLayer): void {
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: WIDTH,
    height: HEIGHT,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe('webgl'),
    views: new MapView({id: 'map'}),
    viewState: VIEW as any,
    layers: [layer],
    onAfterRender: () => {
      const all = (deck as any)?.layerManager?.getLayers() || [];
      // The basemap draws sublayers once its style resolves.
      if (!onFrame || all.length < 3 || all.some((sublayer: any) => !sublayer.isLoaded)) {
        return;
      }
      const copy = document.createElement('canvas');
      copy.width = WIDTH;
      copy.height = HEIGHT;
      const context = copy.getContext('2d')!;
      context.drawImage(deck!.getCanvas()!, 0, 0);
      onFrame(context.getImageData(0, 0, WIDTH, HEIGHT));
    },
    onError: error => {
      throw error;
    }
  });
}

function nextFrame(): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Timed out rendering')), 30_000);
    onFrame = image => {
      onFrame = null;
      window.clearTimeout(timeout);
      resolve(image);
    };
  });
}

/** The frame drawn once it has stopped changing: the style and the tiles load over frames. */
async function settledFrame(): Promise<ImageData> {
  let previous: ImageData | null = null;
  for (let same = 0; same < 5; ) {
    window.requestAnimationFrame(() => deck?.redraw('settle'));
    const image = await nextFrame();
    same = previous && image.data.every((value, i) => value === previous!.data[i]) ? same + 1 : 0;
    previous = image;
  }
  return previous!;
}

/** The number of pixels of each pure color. */
function countColors(image: ImageData): {red: number; blue: number; green: number} {
  const counts = {red: 0, blue: 0, green: 0};
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
    if (r > 200 && g < 50 && b < 50) counts.red++;
    if (b > 200 && g < 50 && r < 50) counts.blue++;
    if (g > 100 && r < 50 && b < 50) counts.green++;
  }
  return counts;
}

/** The tilesets of the deck's BasemapLayer. */
function getTilesets(): unknown[] {
  const basemap = (deck as any).layerManager
    .getLayers()
    .find((layer: any) => layer.id === 'basemap');
  return [...basemap.state.tilesets.values()];
}

describe('globalState', () => {
  test("draws the style's state defaults, and a change without a tile load", async () => {
    const tileRequests: string[] = [];
    const fetch = createTileFetch(tileRequests);
    createDeck(createLayer(null, fetch));
    let colors = countColors(await settledFrame());
    expect(colors.red).toBeGreaterThan(1000);
    expect(colors.green).toBe(0);
    const requests = tileRequests.length;
    const tilesets = getTilesets();

    deck!.setProps({layers: [createLayer({water: '#0000ff', showLand: true}, fetch)]});
    colors = countColors(await settledFrame());
    expect(colors.blue).toBeGreaterThan(1000);
    expect(colors.green).toBeGreaterThan(1000);
    expect(colors.red).toBe(0);
    // The tiles are filtered again, not loaded again.
    expect(tileRequests.slice(requests)).toEqual([]);
    expect(getTilesets()).toEqual(tilesets);

    // A null value gives the default again, as `setGlobalStateProperty(name, null)`.
    deck!.setProps({layers: [createLayer({water: null, showLand: null}, fetch)]});
    colors = countColors(await settledFrame());
    expect(colors.red).toBeGreaterThan(1000);
    expect(colors.green).toBe(0);
    expect(tileRequests.slice(requests)).toEqual([]);
  }, 60_000);

  test('draws a data-driven color again, with no filter that reads the state', async () => {
    const tileRequests: string[] = [];
    const fetch = createTileFetch(tileRequests);
    createDeck(createLayer(null, fetch, DATA_DRIVEN_STYLE));
    let colors = countColors(await settledFrame());
    expect(colors.red).toBeGreaterThan(1000);
    const requests = tileRequests.length;

    deck!.setProps({layers: [createLayer({water: '#0000ff'}, fetch, DATA_DRIVEN_STYLE)]});
    colors = countColors(await settledFrame());
    expect(colors.blue).toBeGreaterThan(1000);
    expect(colors.red).toBe(0);
    expect(tileRequests.slice(requests)).toEqual([]);
  }, 60_000);
});
