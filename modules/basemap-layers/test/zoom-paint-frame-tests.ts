// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  AttributeManager,
  Deck,
  Layer,
  MapView,
  WebMercatorViewport,
  _GlobeView as GlobeView
} from '@deck.gl/core';
import {Model} from '@luma.gl/engine';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MapPathBatches} from '../src/map-path-batches';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {toFixtureUrl} from './reference-render/fixtures';
import {createStableFrameWait} from './stable-frame';
import {createWorkCounter, type WorkCounter} from './work-counter';

/**
 * The tests of the paint that a uniform supplies at the zoom of each frame, for one GPU backend: that
 * of raster layers, the translations, and that of fills with a pattern. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const CELL = 80;
const COLUMNS = 3;
const SIZE = CELL * COLUMNS;
// The middle of a tile at zoom 4, far from the symbols of other tiles.
const CENTER = [11.25, 11];
/** The first zoom of a step of 0.25, a zoom in this step, and the first zoom of the next step. */
const FIRST_ZOOM = 4;
const ZOOM = 4.2;
/** The zoom of the second view of a deck with two views, in the same step. */
const OTHER_ZOOM = 4.1;
const NEXT_ZOOM = 4.25;
const IMAGE = new URL('./reference-render/fixtures/image-source/quadrants.png', import.meta.url).href;

type PaintKind = 'by zoom' | 'constant';
/** Gives a paint value that changes from zoom 4 to 5, or the constant that it is at one zoom. */
type GetValue = (from: number | number[], to: number | number[]) => unknown;

const COLOR_BY_ZOOM = ['interpolate', ['linear'], ['zoom'], 4, '#ff0000', 5, '#00ff00'];

function createGetValue(kind: PaintKind, zoom = ZOOM): GetValue {
  const toStyleValue = (value: number | number[]) => (Array.isArray(value) ? ['literal', value] : value);
  const mix = (a: number, b: number) => a + (b - a) * (zoom - FIRST_ZOOM);
  return (from, to) =>
    kind === 'by zoom'
      ? ['interpolate', ['linear'], ['zoom'], 4, toStyleValue(from), 5, toStyleValue(to)]
      : Array.isArray(from)
        ? from.map((value, i) => mix(value, (to as number[])[i]))
        : mix(from, to as number);
}

const getRasterPaint = (value: GetValue) => ({
  'raster-fade-duration': 0,
  'raster-opacity': value(0, 1),
  'raster-brightness-min': value(0, 0.5),
  'raster-brightness-max': value(1, 0.5),
  'raster-saturation': value(-1, 1),
  'raster-contrast': value(-0.5, 0.5),
  'raster-hue-rotate': value(0, 180)
});

const TEXT = {'text-field': 'HB', 'text-size': 24, 'text-allow-overlap': true};
/** One layer for each cell of the picture. */
const LAYERS: Record<string, (value: GetValue, kind: PaintKind) => any> = {
  'the opacity of an image': value => ({
    type: 'raster',
    source: 'image',
    paint: {'raster-fade-duration': 0, 'raster-opacity': value(0, 1)}
  }),
  'the colors of an image': value => ({
    type: 'raster',
    source: 'image',
    paint: {...getRasterPaint(value), 'raster-opacity': 1}
  }),
  'circle-translate': value => ({
    type: 'circle',
    source: 'point',
    paint: {'circle-radius': 10, 'circle-translate': value([0, 0], [80, 40])}
  }),
  'fill-extrusion-translate': value => ({
    type: 'fill-extrusion',
    source: 'square',
    paint: {'fill-extrusion-height': 1000, 'fill-extrusion-translate': value([0, 0], [40, 40])}
  }),
  'text-translate': value => ({
    type: 'symbol',
    source: 'point',
    layout: TEXT,
    paint: {'text-translate': value([0, 0], [40, 40])}
  }),
  'icon-translate': value => ({
    type: 'symbol',
    source: 'point',
    layout: {'icon-image': 'disc', 'icon-allow-overlap': true},
    paint: {'icon-translate': value([0, 0], [40, 40])}
  }),
  'the opacity of a pattern': value => ({
    type: 'fill',
    source: 'square',
    paint: {'fill-pattern': 'disc', 'fill-opacity': value(0, 1)}
  }),
  'the translation of a pattern': value => ({
    type: 'fill',
    source: 'square',
    paint: {'fill-pattern': 'disc', 'fill-translate': value([0, 0], [40, 40])}
  }),
  'the color of a pattern': (_value, kind) => ({
    type: 'fill',
    source: 'square',
    paint: {
      'fill-pattern': 'disc',
      'fill-color': kind === 'constant' ? 'rgb(204, 51, 0)' : COLOR_BY_ZOOM
    }
  })
};
/** Extrusions and heatmaps, also with one layer for each cell. */
const RAISED_LAYERS: typeof LAYERS = {
  'fill-extrusion-color': (_value, kind) => ({
    type: 'fill-extrusion',
    source: 'square',
    paint: {
      'fill-extrusion-height': 1000,
      'fill-extrusion-color': kind === 'constant' ? 'rgb(204, 51, 0)' : COLOR_BY_ZOOM
    }
  }),
  'fill-extrusion-opacity': value => ({
    type: 'fill-extrusion',
    source: 'square',
    paint: {'fill-extrusion-height': 1000, 'fill-extrusion-opacity': value(0, 1)}
  }),
  'heatmap-opacity': value => ({
    type: 'heatmap',
    source: 'point',
    paint: {'heatmap-opacity': value(0, 1)}
  }),
  'heatmap-intensity': value => ({
    type: 'heatmap',
    source: 'point',
    paint: {'heatmap-intensity': value(0, 5)}
  }),
  'heatmap-radius': value => ({
    type: 'heatmap',
    source: 'point',
    paint: {'heatmap-intensity': 2, 'heatmap-radius': value(0, 100)}
  })
};

/** The sources of a cell: a point in its middle, and a square and an image around it. */
function getCellSources(index: number): Record<string, any> {
  const viewport = new WebMercatorViewport({
    width: SIZE, height: SIZE, longitude: CENTER[0], latitude: CENTER[1], zoom: ZOOM
  });
  const [x, y] = [index % COLUMNS, Math.floor(index / COLUMNS)].map(cell => (cell + 0.4) * CELL);
  const at = (dx: number, dy: number) => viewport.unproject([x + dx, y + dy]);
  const square = [at(-16, -16), at(16, -16), at(16, 16), at(-16, 16)];
  return {
    image: {type: 'image', url: IMAGE, coordinates: square},
    point: {type: 'geojson', buffer: 0, data: {type: 'Point', coordinates: at(0, 0)}},
    square: {type: 'geojson', data: {type: 'Polygon', coordinates: [[...square, square[0]]]}}
  };
}

const BACKGROUND = {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}};

type Scene = {cells: string[]; getStyle: (kind: PaintKind, zoom?: number) => any};

/** A scene with one of `layers` in each cell. */
function createCellScene(layers: typeof LAYERS): Scene {
  const names = Object.keys(layers);
  return {
    cells: names,
    getStyle: kind => ({
      version: 8,
      sprite: toFixtureUrl('https://sprites/sdf-disc'),
      sources: Object.fromEntries(
        names.map((name, index) => [
          name,
          getCellSources(index)[layers[name](createGetValue(kind), kind).source]
        ])
      ),
      layers: [
        BACKGROUND,
        ...names.map(name => ({id: name, ...layers[name](createGetValue(kind), kind), source: name}))
      ]
    })
  };
}

/** The scenes: a layer in each cell, or one layer in the complete view. */
const SCENES: Record<string, Scene> = {
  'an image, translations and patterns': createCellScene(LAYERS),
  'extrusions and heatmaps': createCellScene(RAISED_LAYERS),
  'the color and opacity of a background': {
    cells: ['background'],
    getStyle: kind => ({
      version: 8,
      sources: {},
      layers: [
        BACKGROUND,
        {
          id: 'top',
          type: 'background',
          paint: {
            'background-color': kind === 'constant' ? 'rgb(204, 51, 0)' : COLOR_BY_ZOOM,
            'background-opacity': createGetValue(kind)(0, 1)
          }
        }
      ]
    })
  },
  'raster tiles': {
    cells: ['all tiles'],
    getStyle: (kind, zoom) => ({
      version: 8,
      sources: {tiles: {type: 'raster', tiles: [`${IMAGE}?tile={z}/{x}/{y}`], tileSize: 256}},
      layers: [
        BACKGROUND,
        {
          id: 'tiles',
          type: 'raster',
          source: 'tiles',
          paint: getRasterPaint(createGetValue(kind, zoom))
        }
      ]
    })
  }
};

/** The number of pixels that are not white in a cell, and their largest difference to another frame. */
function compareCell(frame: ImageData, other: ImageData, index: number, columns: number) {
  const size = SIZE / columns;
  let colored = 0;
  let largest = 0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const row = Math.floor(index / columns) * size + y;
      const pixel = (row * SIZE + (index % columns) * size + x) * 4;
      const channels = [pixel, pixel + 1, pixel + 2];
      colored += channels.some(channel => frame.data[channel] < 250) ? 1 : 0;
      largest = Math.max(
        largest,
        ...channels.map(channel => Math.abs(frame.data[channel] - other.data[channel]))
      );
    }
  }
  return {colored, largest};
}

/** Registers the tests of the paint at the zoom of each frame for one GPU backend. */
export function defineZoomPaintFrameTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;
  let counter: WorkCounter | null = null;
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

  const getViewState = (zoom: number) => ({longitude: CENTER[0], latitude: CENTER[1], zoom});

  /** Draws a scene in a new deck. */
  async function drawScene(name: string, kind: PaintKind, place: 'map' | 'globe', zoom: number) {
    const {getStyle} = SCENES[name];
    const style = getStyle(kind);
    if (!deck) {
      parent = document.createElement('div');
      document.body.append(parent);
      deck = new Deck({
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
    deck.setProps({
      viewState: getViewState(zoom),
      layers: [
        new BasemapLayer({id: kind, mode: place, style, fontFamily: 'sans-serif', labelPlacementInterval: 0} as any)
      ]
    });
    return stableFrames.waitForStableFrame({
      frames: 3,
      isSame: (previous, current) => compareCell(current, previous, 0, 1).largest === 0,
      isReady: ({layerManager}: any) =>
        layerManager.getLayers().every(({id, isLoaded}: Layer) => isLoaded && id.startsWith(kind))
    });
  }

  /** Changes the zoom, and returns a frame at this zoom. */
  async function zoomTo(zoom: number): Promise<ImageData> {
    deck!.setProps({viewState: getViewState(zoom)});
    // A raster is on the pixel grid only when the view rests, which takes 100 ms.
    await new Promise(resolve => setTimeout(resolve, 200));
    return stableFrames.waitForStableFrame({
      frames: 2,
      afterFrames: 2,
      isSame: (previous, current) => compareCell(current, previous, 0, 1).largest === 0
    });
  }

  /** Draws raster tiles in two views, one above the other, at `ZOOM` and `OTHER_ZOOM`. */
  async function drawTwoViews(id: string, style: any): Promise<ImageData> {
    if (!deck) {
      parent = document.createElement('div');
      document.body.append(parent);
      deck = new Deck({
        parent,
        width: SIZE,
        height: SIZE,
        useDevicePixels: false,
        deviceProps: {type: deviceType, adapters},
        views: [
          new MapView({id: 'top', height: '50%'}),
          new MapView({id: 'bottom', y: '50%', height: '50%'})
        ],
        viewState: {top: getViewState(ZOOM), bottom: getViewState(OTHER_ZOOM)},
        onError: stableFrames.fail,
        ...stableFrames.deckProps
      } as any);
    }
    deck.setProps({layers: [new BasemapLayer({id, mode: 'map', style} as any)]});
    return stableFrames.waitForStableFrame({
      frames: 3,
      isSame: (previous, current) => compareCell(current, previous, 0, 1).largest === 0,
      isReady: ({layerManager}: any) =>
        layerManager.getLayers().every((layer: Layer) => layer.isLoaded && layer.id.startsWith(id))
    });
  }

  const cases = Object.keys(SCENES).flatMap(name =>
    (['map', 'globe'] as const).map(place => [name, place] as const)
  );
  describe(`${deviceType}: paint between two zoom steps`, () => {
    test.each(cases)('%s on a %s have it without an update of the data', async (name, place) => {
      const {cells} = SCENES[name];
      const expected = await drawScene(name, 'constant', place, ZOOM);
      await drawScene(name, 'by zoom', place, FIRST_ZOOM);
      counter = createWorkCounter({Layer, AttributeManager, Model, MapPathBatches});
      const actual = await zoomTo(ZOOM);
      await saveFrame?.(
        `zoom-paint-frame-${place}-${name}`.replaceAll(/[ ,]+/g, '-'),
        (deck!.getCanvas() as HTMLCanvasElement).toDataURL()
      );
      const columns = cells.length > 1 ? COLUMNS : 1;
      cells.forEach((cell, index) => {
        const {colored, largest} = compareCell(actual, expected, index, columns);
        expect.soft(colored, cell).toBeGreaterThan(100);
        expect.soft(largest, cell).toBeLessThanOrEqual(3);
      });
      // Also at the next step of 0.25 zoom levels.
      await zoomTo(NEXT_ZOOM);
      const {layersInitialized, attributeUpdates} = counter.counts;
      expect.soft({layersInitialized, attributeUpdates}).toEqual({
        layersInitialized: 0,
        attributeUpdates: 0
      });
    });

    test('raster tiles in two views have the paint of the zoom of each view', async () => {
      const {getStyle} = SCENES['raster tiles'];
      const top = await drawTwoViews('constant-top', getStyle('constant', ZOOM));
      const bottom = await drawTwoViews('constant-bottom', getStyle('constant', OTHER_ZOOM));
      const actual = await drawTwoViews('by-zoom', getStyle('by zoom'));
      // The cells of a grid with two columns: the first two are in the view at the top.
      for (const [index, expected, other] of [
        [0, top, bottom], [1, top, bottom], [2, bottom, top], [3, bottom, top]
      ] as const) {
        const {colored, largest} = compareCell(actual, expected, index, 2);
        expect.soft(colored, `cell ${index}`).toBeGreaterThan(100);
        expect.soft(largest, `cell ${index}`).toBeLessThanOrEqual(3);
        expect.soft(compareCell(actual, other, index, 2).largest, `cell ${index}`).toBeGreaterThan(8);
      }
    });
  });
}
