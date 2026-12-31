// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {AttributeManager, Deck, Layer, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {Model} from '@luma.gl/engine';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MapPathBatches} from '../src/map-path-batches';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {getColorBox} from './covered-box';
import {toFixtureUrl} from './reference-render/fixtures';
import {createStableFrameWait} from './stable-frame';
import {createWorkCounter, type MethodCounts, type WorkCounter} from './work-counter';

/**
 * The tests of `text-size` and `icon-size` between two zoom steps, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 256;
// The middle of a tile at zoom 4, far from the symbols of other tiles.
const CENTER = [11.25, 11];
const START_ZOOM = 4;
// Between two steps of 0.25 zoom levels. The glyphs along lines are placed at steps of 1 / 128.
const ZOOM = 4.1875;
/** The sizes at `ZOOM` over those at zoom 4: they become 2 times as large from zoom 4 to 5. */
const GROWTH = 1.1875;

const RED = '#ff0000';

type SizeKind = 'constant' | 'by zoom' | 'by zoom and feature';

function getSize(size: number, kind: SizeKind): unknown {
  const lower = kind === 'by zoom' ? size : ['*', size, ['get', 'one']];
  return kind === 'constant'
    ? size * GROWTH
    : ['interpolate', ['linear'], ['zoom'], START_ZOOM, lower, START_ZOOM + 1, 2 * size];
}

/** A red symbol. A test draws one of them, so that it compiles few shaders. */
type SymbolCase = {
  getLayout: (getSizeAtZoom: (size: number) => unknown) => Record<string, unknown>;
  paint?: Record<string, unknown>;
  isLine?: boolean;
  /** Not on both, because the software renderer of the rendering suite compiles slowly. */
  places: ('map' | 'globe')[];
};
const TEXT_HALO = {'text-halo-color': RED, 'text-halo-width': 3};

const SYMBOLS: Record<string, SymbolCase> = {
  text: {
    getLayout: size => ({'text-field': 'HHHH', 'text-size': size(24), 'text-offset': [0, 0.5]}),
    paint: TEXT_HALO,
    places: ['map']
  },
  'text along a line': {
    getLayout: size => ({
      'text-field': 'HHHH',
      'text-size': size(24),
      'text-offset': [0, 0.5],
      'symbol-placement': 'line-center'
    }),
    paint: TEXT_HALO,
    isLine: true,
    places: ['map', 'globe']
  },
  'an icon': {
    getLayout: size => ({'icon-image': 'disc', 'icon-size': size(1.5), 'icon-offset': [10, 0]}),
    paint: {'icon-halo-color': RED, 'icon-halo-width': 3},
    places: ['map']
  },
  'an icon fitted to text': {
    // The icon covers the text at zoom 5, and has this size times `icon-size` over that of zoom 5.
    getLayout: size => ({
      'text-field': 'HHHH',
      'text-size': size(16),
      'icon-image': 'disc',
      'icon-size': size(2),
      'icon-text-fit': 'both'
    }),
    paint: {'text-opacity': 0},
    places: ['map']
  }
};

function getStyle({getLayout, paint, isLine}: SymbolCase, kind: SizeKind): any {
  const [x, y] = CENTER;
  const geometry = isLine
    ? {type: 'LineString', coordinates: [-7, 7].map(reach => [x + reach, y])}
    : {type: 'Point', coordinates: CENTER};
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      symbols: {type: 'geojson', data: {type: 'Feature', properties: {one: 1}, geometry}}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'symbols',
        layout: getLayout(size => getSize(size, kind)),
        paint: {'text-color': RED, 'icon-color': RED, ...paint}
      }
    ]
  };
}

/** The number of pixels whose colors differ by more than `limit`. */
function countDifferences(a: ImageData, b: ImageData, limit: number): number {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if ([0, 1, 2].some(k => Math.abs(a.data[i + k] - b.data[i + k]) > limit)) {
      count++;
    }
  }
  return count;
}

/** What a test measures at `ZOOM`. */
type Measures = {
  frame: ImageData;
  /** The box around the symbol, and that at `START_ZOOM`. */
  box: number[];
  startBox: number[];
  /** The work of the zoom from `START_ZOOM`. */
  work: Pick<MethodCounts, 'layersInitialized' | 'attributeUpdates'>;
};

/** Registers the tests of symbol sizes between two zoom steps for one GPU backend. */
export function defineSymbolZoomSizeTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let counter: WorkCounter | null = null;
  // The basemap, the background and the text or the icons.
  const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 3});

  afterEach(() => {
    stableFrames.cancel();
    counter?.restore();
    counter = null;
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
  });

  function createDeck(place: 'map' | 'globe'): Deck<any> {
    parent = document.createElement('div');
    document.body.append(parent);
    return new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      views: place === 'globe' ? new GlobeView({resolution: 5}) : new MapView(),
      onError: stableFrames.fail,
      ...stableFrames.deckProps
    } as any);
  }

  /** Waits until the symbol of `style` is drawn the same in three frames. */
  async function getStableFrame(style: any): Promise<Pick<Measures, 'frame' | 'box'>> {
    const layout = JSON.stringify(style.layers[1].layout);
    const image = await stableFrames.waitForStableFrame({
      frames: 2,
      isSame: (previous, current) => {
        const box = getColorBox(current, 0);
        return box.every(Number.isFinite) && `${box}` === `${getColorBox(previous, 0)}`;
      },
      // Not the frames that still show the symbol of the last style.
      isReady: ({layerManager}: any) =>
        layerManager
          .getLayers()
          .some(({props}: any) => JSON.stringify(props.styleLayer?.layout) === layout)
    });
    return {frame: image, box: getColorBox(image, 0)};
  }

  /**
   * Draws a symbol at `START_ZOOM`, and then at `ZOOM`. A second size changes the style of the same
   * layer, which then keeps its shaders.
   */
  async function draw(name: string, place: 'map' | 'globe', kind: SizeKind): Promise<Measures> {
    deck ??= createDeck(place);
    const style = getStyle(SYMBOLS[name], kind);
    const camera = {longitude: CENTER[0], latitude: CENTER[1], zoom: START_ZOOM};
    deck.setProps({
      viewState: camera,
      layers: [
        new BasemapLayer({
          id: 'basemap',
          mode: place,
          style,
          fontFamily: 'sans-serif',
          labelPlacementInterval: 0,
          pickable: true
        })
      ]
    });
    const {box: startBox} = await getStableFrame(style);
    counter = createWorkCounter({Layer, AttributeManager, Model, MapPathBatches});
    deck.setProps({viewState: {...camera, zoom: ZOOM}});
    const result = await getStableFrame(style);
    const {layersInitialized, attributeUpdates} = counter.counts;
    counter.restore();
    counter = null;
    await saveFrame?.(
      `symbol-zoom-size-${place}-${name}-${kind}`.replaceAll(' ', '-'),
      (deck.getCanvas() as HTMLCanvasElement).toDataURL()
    );
    return {...result, startBox, work: {layersInitialized, attributeUpdates}};
  }

  const cases = Object.entries(SYMBOLS).flatMap(([name, {places}]) =>
    places.map(place => [name, place] as const)
  );
  describe(`${deviceType}: the size of a symbol between two zoom steps`, () => {
    test.each(cases)('%s on a %s has it without an update of the data', async (name, place) => {
      const expected = await draw(name, place, 'constant');
      for (const kind of ['by zoom', 'by zoom and feature'] as const) {
        const {frame: actual, box, startBox, work} = await draw(name, place, kind);
        // The size changes with the zoom.
        expect.soft(box[2] - box[0] - (startBox[2] - startBox[0]), kind).toBeGreaterThan(3);
        const largest = Math.max(...box.map((side, i) => Math.abs(side - expected.box[i])));
        expect.soft(largest, `${kind} ${JSON.stringify([expected.box, box])}`).toBeLessThan(0.1);
        expect.soft(countDifferences(expected.frame, actual, 8), kind).toBe(0);
        // No attribute is made again. The glyphs along lines are placed for each zoom, also at a
        // constant size: this is not an update of an attribute.
        expect.soft(work, kind).toEqual({layersInitialized: 0, attributeUpdates: 0});
      }
      if (name === 'text') {
        // It is picked where it is drawn, and not in the box of its larger size in the data, which
        // reaches more than 20 pixels farther on each side.
        const [left, top, right, bottom] = expected.box;
        const isPicked = async (x: number) =>
          Boolean(await deck!.pickObjectAsync({x, y: (top + bottom) / 2}));
        const picks = [left - 14, left + 6, right - 6, right + 14].map(isPicked);
        expect.soft(await Promise.all(picks)).toEqual([false, true, true, false]);
      }
    });
  });
}
