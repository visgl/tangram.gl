// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, _GlobeView as GlobeView, MapView, type View} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';

// A picked label reports its feature in longitude/latitude, and the tile it was placed for.

const SIZE = 256;

/**
 * How long to wait for the label to become pickable. Deck start-up, shader compiles and the first
 * draws run on software WebGL in CI, beside other browser test files: with coverage instrumentation
 * they took more than 25 s on some runs. This stays below the test's own timeout, so that a label
 * that never becomes pickable fails with the message below.
 */
const PICKABLE_TIMEOUT_MS = 50_000;

/** The center of tile 1-1-1, (0.75, 0.75) of the world. */
const ANCHOR = [90, (360 / Math.PI) * Math.atan(Math.exp(-0.5 * Math.PI)) - 90];

type ViewState = {longitude: number; latitude: number; zoom: number};

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
let polling = false;

function cleanup() {
  polling = false;
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
}

afterEach(cleanup);

/** Each tile holds one labelled point at its center, in tile-local coordinates. */
const fetchTile = async (url: string) => {
  const [z, x, y] = url
    .match(/(\d+)\/(\d+)\/(\d+)\.mvt/)!
    .slice(1)
    .map(Number);
  return [
    {
      type: 'Feature',
      properties: {layerName: 'place', name: `T${z}${x}${y}`},
      geometry: {type: 'Point', coordinates: [0.5, 0.5]}
    }
  ];
};

const STYLE = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {
      id: 'place',
      type: 'symbol',
      source: 'tiles',
      'source-layer': 'place',
      layout: {'text-field': ['get', 'name'], 'text-size': 20},
      paint: {'text-color': '#000000'}
    }
  ]
} as any;

/**
 * Resolves with the first feature picked at `x`, `y` once every sublayer has loaded: a style
 * resolves, and the tile and font load, over several frames. Each animation frame draws once and
 * picks once, also while sublayers still load, so the wait never depends on a frame that deck
 * draws by itself, and ends at the first frame that has the label.
 */
function pickWhenDrawn(x: number, y: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const start = performance.now();
    polling = true;
    const finish = (settle: () => void) => {
      polling = false;
      settle();
    };
    const poll = () => {
      if (!polling) {
        return;
      }
      let info: any = null;
      try {
        const layers = (deck as any)?.layerManager?.getLayers() || [];
        // A basemap draws no sublayers until its style resolves.
        if (layers.length >= 2 && layers.every((layer: any) => layer.isLoaded)) {
          // `redraw` draws at once: the label is placed before the pick reads it.
          deck!.redraw('poll');
          info = deck!.pickObject({x, y, radius: 4});
        }
      } catch (error) {
        // An error in an animation frame would otherwise end the polling silently.
        finish(() => reject(error));
        return;
      }
      // The pickable background is picked until the label draws over it.
      if (info?.object?.properties) {
        finish(() => resolve(info));
      } else if (performance.now() - start > PICKABLE_TIMEOUT_MS) {
        finish(() => reject(new Error('Timed out waiting for a pickable label')));
      } else {
        window.requestAnimationFrame(poll);
      }
    };
    window.requestAnimationFrame(poll);
  });
}

function createDeck(
  layer: unknown,
  viewState: ViewState,
  view: View = new MapView({id: 'map'})
): void {
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe('webgl'),
    views: view,
    viewState: viewState as any,
    layers: [layer as any],
    onError: error => {
      throw error;
    }
  });
}

/** A basemap whose vector tile layers are pickable, as an application can make them. */
class PickableBasemapLayer extends BasemapLayer {
  static layerName = 'PickableBasemapLayer';
  renderLayers(): any {
    return (super.renderLayers() as any[]).map(layer => layer.clone({pickable: true}));
  }
}

describe('a picked label', () => {
  test('reports its feature in longitude/latitude and its tile', async () => {
    const basemap = new PickableBasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: fetchTile,
      style: STYLE
    } as any);
    createDeck(basemap, {longitude: ANCHOR[0], latitude: ANCHOR[1], zoom: 1.2});
    const info = await pickWhenDrawn(SIZE / 2, SIZE / 2);
    expect(info.object.properties.name).toBe('T111');
    expect(info.tile?.id).toBe('1-1-1');
    const [lng, lat] = info.object.geometry.coordinates;
    expect(lng).toBeCloseTo(ANCHOR[0], 4);
    expect(lat).toBeCloseTo(ANCHOR[1], 4);
  }, 60_000);

  test('is picked in the complete box of its vertical text', async () => {
    const [background, place] = STYLE.layers;
    const basemap = new PickableBasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: fetchTile,
      style: {
        ...STYLE,
        layers: [
          background,
          {
            ...place,
            layout: {
              ...place.layout,
              // The ink of these characters is flat, so there is much space between them.
              'text-field': '一一一一',
              'text-writing-mode': ['vertical'],
              // The offset turns with the text: one character down.
              'text-offset': [1, 0],
              // With an image, the offset of all labels can be one value.
              'icon-image': 'missing'
            }
          }
        ]
      }
    } as any);
    createDeck(basemap, {longitude: ANCHOR[0], latitude: ANCHOR[1], zoom: 1.2});
    // Four characters of 20 pixels, one below the other: this point is between two of them.
    const [x, y] = [SIZE / 2, SIZE / 2 + 20];
    const info = await pickWhenDrawn(x, y);
    expect(info.object.properties.name).toBe('T111');
    const isPicked = (dx: number, dy: number) =>
      Boolean(deck!.pickObject({x: x + dx, y: y + dy})?.object?.properties);
    expect(isPicked(0, 36)).toBe(true);
    expect(isPicked(0, -36)).toBe(true);
    expect(isPicked(0, 50)).toBe(false);
    expect(isPicked(0, -50)).toBe(false);
    // The box of the horizontal text would reach here.
    expect(isPicked(25, 0)).toBe(false);
    expect(isPicked(-25, 0)).toBe(false);
  }, 60_000);

  test('is picked one time on a globe when the buffers of four tiles have its point', async () => {
    // Four tiles of each zoom level meet at longitude and latitude 0.
    const coordinates = [0.1, 0.1];
    const [background, {'source-layer': _, ...places}] = STYLE.layers;
    const basemap = new PickableBasemapLayer({
      id: 'basemap',
      mode: 'globe',
      style: {
        version: 8,
        sources: {
          tiles: {
            type: 'geojson',
            data: {
              type: 'Feature',
              properties: {name: 'Place'},
              geometry: {type: 'Point', coordinates}
            }
          }
        },
        layers: [background, {...places, layout: {...places.layout, 'text-allow-overlap': true}}]
      }
    } as any);
    const [longitude, latitude] = coordinates;
    createDeck(basemap, {longitude, latitude, zoom: 3}, new GlobeView({id: 'globe'}));
    await pickWhenDrawn(SIZE / 2, SIZE / 2);
    const picked = deck!.pickMultipleObjects({x: SIZE / 2, y: SIZE / 2, radius: 4});
    const names = picked.map(({object}) => object?.properties?.name).filter(Boolean);
    // The glyphs of a text and its box are two layers. Each of them returns the label one time.
    expect(names).toEqual(['Place', 'Place']);
  }, 60_000);
});
