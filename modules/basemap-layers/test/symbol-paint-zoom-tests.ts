// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  AttributeManager,
  Deck,
  Layer,
  LayerExtension,
  MapView,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import {MaskExtension} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {Model} from '@luma.gl/engine';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MapPathBatches} from '../src/map-path-batches';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {toFixtureUrl} from './reference-render/fixtures';
import {createStableFrameWait} from './stable-frame';
import {createWorkCounter, type WorkCounter} from './work-counter';

/**
 * The tests of the paint of symbols that depends on the zoom only, for one GPU backend. The browser
 * suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 192;
// The middle of a tile at zoom 4, far from the symbols of other tiles.
const CENTER = [11.25, 11];
/** The paint changes from the first of these zooms to the last one: in one step of 0.25. */
const FIRST_ZOOM = 4;
const ZOOM = 4.125;
const HIDDEN_ZOOM = 4.25;

/** A number, or red, green and blue in 0-255. */
type PaintValue = number | number[];
/** Two values of a paint property, at `FIRST_ZOOM` and at `HIDDEN_ZOOM`. */
type PaintRange = [from: PaintValue, to: PaintValue];

const PAINT: Record<string, PaintRange> = {
  color: [[255, 55, 0], [55, 255, 0]],
  opacity: [1, 0],
  'halo-color': [[0, 0, 255], [0, 200, 55]],
  'halo-width': [4, 0],
  'halo-blur': [0, 2]
};

/** Makes the text darker, on WebGL only: deck.gl has no filter for the color of text on WebGPU. */
class DarkColorExtension extends LayerExtension {
  static extensionName = 'DarkColorExtension';

  getShaders(this: Layer) {
    const inject = {'vs:DECKGL_FILTER_COLOR': 'color.rgb *= 0.5;'};
    return this.context.device.type === 'webgl' ? {inject} : {};
  }
}

type PaintKind = 'by zoom' | 'constant';

/** A paint value that depends on the zoom, or the constant that it is at `ZOOM`. */
function getPaintValue([from, to]: PaintRange, kind: PaintKind): unknown {
  const toStyleValue = (value: PaintValue) =>
    Array.isArray(value) ? `rgb(${value.join()})` : value;
  if (kind === 'by zoom') {
    const stops = [FIRST_ZOOM, toStyleValue(from), HIDDEN_ZOOM, toStyleValue(to)];
    return ['interpolate', ['linear'], ['zoom'], ...stops];
  }
  const factor = (ZOOM - FIRST_ZOOM) / (HIDDEN_ZOOM - FIRST_ZOOM);
  const mix = (a: number, b: number) => a + (b - a) * factor;
  return toStyleValue(
    Array.isArray(from) ? from.map((value, i) => mix(value, (to as number[])[i])) : mix(from, to as number)
  );
}

/** Two symbols, one above the other. */
type SymbolCase = {
  layout: Record<string, unknown>;
  part: 'text' | 'icon';
  /** Paint that does not depend on the zoom. */
  otherPaint?: Record<string, unknown>;
  /** Whether the layers have a mask that shows the complete view, and a filter for their colors. */
  hasExtensions?: boolean;
  /** The number of draws of the glyphs or of the icons in a frame. */
  draws: number;
  places: ('map' | 'globe')[];
  /** Whether the symbols are along lines, from west to east, and not at points. */
  isAlongLine?: boolean;
};
const TEXT = {'text-field': 'HB', 'text-size': 32, 'text-allow-overlap': true};
const SYMBOLS: Record<string, SymbolCase> = {
  text: {layout: TEXT, part: 'text', draws: 2, places: ['map', 'globe']},
  // The shaders of this text use 12 uniform buffers. WebGPU does not permit more.
  'masked, darker and translated text with a halo color of the feature': {
    layout: TEXT,
    part: 'text',
    otherPaint: {'text-halo-color': ['get', 'color'], 'text-translate': [9, 9]},
    hasExtensions: true,
    draws: 2,
    places: ['map']
  },
  'text along a line': {
    layout: {...TEXT, 'symbol-placement': 'line'},
    part: 'text',
    draws: 2,
    places: ['map'],
    isAlongLine: true
  },
  'an icon': {
    layout: {'icon-image': 'disc', 'icon-allow-overlap': true},
    part: 'icon',
    draws: 1,
    places: ['map']
  }
};

function getStyle({layout, part, otherPaint, isAlongLine}: SymbolCase, kind: PaintKind): any {
  const [x, y] = CENTER;
  const paint = Object.entries(PAINT).map(([name, range]) => [
    `${part}-${name}`,
    getPaintValue(range, kind)
  ]);
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      symbols: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: ['#ff00ff', '#ffff00'].map((color, i) => {
            const latitude = y + 1.5 - 3 * i;
            const line = [x - 8, x + 8].map(longitude => [longitude, latitude]);
            return {
              type: 'Feature',
              properties: {color},
              geometry: isAlongLine
                ? {type: 'LineString', coordinates: line}
                : {type: 'Point', coordinates: [x, latitude]}
            };
          })
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'symbols',
        layout,
        paint: {...Object.fromEntries(paint), ...otherPaint}
      }
    ]
  };
}

/** The number of pixels with a color, the most red, and the largest difference to another frame. */
function compareFrames(
  {data}: ImageData,
  other?: ImageData
): {colored: number; red: number; largest: number} {
  let colored = 0;
  let red = 0;
  let largest = 0;
  for (let i = 0; i < data.length; i += 4) {
    colored += data[i] + data[i + 1] + data[i + 2] > 60 ? 1 : 0;
    red = Math.max(red, data[i]);
    for (let k = i; other && k < i + 3; k++) {
      largest = Math.max(largest, Math.abs(data[k] - other.data[k]));
    }
  }
  return {colored, red, largest};
}

/** Registers the tests of the paint of symbols between two zoom steps for one GPU backend. */
export function defineSymbolPaintZoomTests({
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

  const getViewState = (zoom: number) => ({longitude: CENTER[0], latitude: CENTER[1], zoom});

  /** Draws the symbols at `ZOOM`. */
  async function drawSymbols(
    symbols: SymbolCase,
    kind: PaintKind,
    place: 'map' | 'globe'
  ): Promise<ImageData> {
    const style = getStyle(symbols, kind);
    const props: any = {
      id: 'basemap',
      mode: place,
      fontFamily: 'sans-serif',
      labelPlacementInterval: 0,
      pickable: true
    };
    const layers: Layer[] = [];
    if (symbols.hasExtensions) {
      const extensions = [new MaskExtension(), new DarkColorExtension()];
      Object.assign(props, {extensions, maskId: 'mask'});
      const polygon = [[0, 0], [22, 0], [22, 22], [0, 22]];
      layers.push(
        new SolidPolygonLayer({id: 'mask', operation: 'mask', data: [polygon], getPolygon: (d: any) => d})
      );
    }
    deck!.setProps({
      viewState: getViewState(ZOOM),
      layers: [...layers, new BasemapLayer({...props, style})]
    });
    const paint = JSON.stringify(style.layers[1].paint);
    return stableFrames.waitForStableFrame({
      frames: 2,
      isSame: (previous, current) =>
        compareFrames(current).colored > 200 && compareFrames(current, previous).largest === 0,
      // Not the frames that still show the symbols of the last style.
      isReady: ({layerManager}: any) =>
        layerManager
          .getLayers()
          .some(({props: {styleLayer}}: any) => JSON.stringify(styleLayer?.paint) === paint)
    });
  }

  /** Changes the zoom, and returns a frame with its number of draws. */
  async function zoomTo(zoom: number): Promise<{frame: ImageData; draws: number}> {
    deck!.setProps({viewState: getViewState(zoom)});
    let draws = 0;
    const frame = await stableFrames.waitForStableFrame({
      frames: 2,
      afterFrames: 2,
      isReady: () => {
        draws = counter!.counts.draws;
        counter!.counts.draws = 0;
        return true;
      }
    });
    return {frame, draws};
  }

  const cases = Object.entries(SYMBOLS).flatMap(([name, {places}]) =>
    places.map(place => [name, place] as const)
  );
  describe(`${deviceType}: the paint of symbols between two zoom steps`, () => {
    test.each(cases)('%s on a %s has it without an update of the data', async (name, place) => {
      deck = createDeck(place);
      const expected = await drawSymbols(SYMBOLS[name], 'constant', place);
      const actual = await drawSymbols(SYMBOLS[name], 'by zoom', place);
      await saveFrame?.(
        `symbol-paint-zoom-${place}-${name}`.replaceAll(' ', '-'),
        (deck.getCanvas() as HTMLCanvasElement).toDataURL()
      );
      expect.soft(compareFrames(actual, expected).largest).toBeLessThanOrEqual(3);

      counter = createWorkCounter({Layer, AttributeManager, Model, MapPathBatches});
      const first = await zoomTo(FIRST_ZOOM);
      // The opacity is 1 there, and 0.5 at `ZOOM`.
      expect.soft([actual, first.frame].map(frame => compareFrames(frame).red > 200)).toEqual([false, true]);
      // The next step of 0.25 zoom levels. At an opacity of 0, neither the symbols nor their halos
      // are drawn.
      const hidden = await zoomTo(HIDDEN_ZOOM);
      expect.soft(compareFrames(hidden.frame).colored).toBe(0);
      expect.soft(first.draws - hidden.draws).toBe(SYMBOLS[name].draws);
      const {layersInitialized, attributeUpdates} = counter.counts;
      expect.soft({layersInitialized, attributeUpdates}).toEqual({
        layersInitialized: 0,
        attributeUpdates: 0
      });
      if (SYMBOLS[name].part === 'text') {
        // As in MapLibre GL JS, text with an opacity of 0 is found.
        const y = deck.getViewports()[0].project([CENTER[0], CENTER[1] + 1.5])[1];
        const picked = await deck.pickObjectsAsync({x: 0, y: y - 4, width: SIZE, height: 8});
        const colors = picked.map(({object}) => object?.properties?.color).filter(Boolean);
        expect.soft(colors).toEqual(['#ff00ff']);
      }
    });
  });
}
