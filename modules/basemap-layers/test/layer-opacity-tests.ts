// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView, type View} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {Device} from '@luma.gl/core';
import {afterEach, beforeEach, describe, expect, type MockInstance, test, vi} from 'vitest';
import {BasemapLayer, type BasemapLayerProps} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';
import {box} from './fill-style-tests';

/**
 * The tests of `fill-layer-opacity` and `line-layer-opacity` that run on both GPU backends, and what
 * all tests of these properties use. `layer-opacity.browser.spec.ts` has the other tests.
 */

/** The zoom that the features are for: a degree is 45.5 pixels. */
export const ZOOM = 5;

export type Paint = Record<string, unknown>;

/** A style layer of a test. */
export type TestLayer = {id: string; type: 'fill' | 'line'; features: any[]; paint: Paint};

type TestProps = Partial<BasemapLayerProps> & {
  /** More sources of the style. */
  sources?: Record<string, any>;
  terrain?: {source: string};
};

export const createLine = (...coordinates: number[][]) => ({
  type: 'Feature',
  geometry: {type: 'LineString', coordinates},
  properties: {}
});

/** A basemap of `layers` on a white page. */
export function createBasemap(
  layers: TestLayer[],
  {sources, terrain, ...props}: TestProps = {}
): BasemapLayer {
  const getSource = ({id, features}: TestLayer) => [
    id,
    {type: 'geojson', data: {type: 'FeatureCollection', features}}
  ];
  return new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    style: {
      version: 8,
      transition: {duration: 0, delay: 0},
      ...(terrain && {terrain}),
      sources: {...Object.fromEntries(layers.map(getSource)), ...sources},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
        ...layers.map(({id, type, paint}) => ({
          id,
          type,
          source: id,
          // The shader antialiases a round end, and only the canvas a flat one.
          ...(type === 'line' ? {layout: {'line-cap': 'round'}} : {}),
          paint
        }))
      ]
    },
    ...props
  } as BasemapLayerProps);
}

/** Draws a frame of a test with the function of `createBackendRenderer`. */
type Render = ReturnType<typeof createBackendRenderer>;

/** A view of a test. */
export type OpacityView = {
  name: string;
  /** The longitudes and latitudes that the features are around. */
  places: [number, number][];
  view: () => View | View[];
  viewState: Record<string, unknown>;
  props?: TestProps;
};

const FILL = {color: [255, 0, 0], opacity: 0.5};
const LINE = {color: [0, 0, 255], opacity: 0.25};

/**
 * Draws a `fill` and a `line` style layer below the layers of `above`, and expects that each pixel in
 * the features of a layer has their color one time, with the opacity of the layer, although the
 * features overlap. One Deck draws all frames: a software GPU needs seconds for the shaders of a new
 * one. Returns the pixels inside the features of each layer.
 */
export async function expectDrawnOnce(
  render: Render,
  {places, view, viewState, props}: OpacityView,
  above: TestLayer[] = []
): Promise<{fill: number[]; line: number[]}> {
  // The features cross a corner of four tiles, if a place is one.
  const squares = places.flatMap(([x, y]) => [
    box(x - 0.5, y - 0.1, x + 0.2, y + 0.5),
    box(x - 0.2, y + 0.2, x + 0.5, y + 0.8)
  ]);
  const lines = places.flatMap(([x, y]) => [
    createLine([x - 0.5, y - 0.9], [x + 0.5, y - 0.3]),
    createLine([x - 0.5, y - 0.3], [x + 0.5, y - 0.9])
  ]);
  const draw = async (fillPaint: Paint, linePaint: Paint) => {
    const layers: TestLayer[] = [
      {id: 'fill', type: 'fill', features: squares, paint: {'fill-color': '#ff0000', ...fillPaint}},
      {
        id: 'line',
        type: 'line',
        features: lines,
        paint: {'line-color': '#0000ff', 'line-width': 10, ...linePaint}
      },
      ...above
    ];
    const image = await render([createBasemap(layers, props)], {
      view: view() as View,
      viewState,
      update: true
    });
    return image.data;
  };
  const without = await draw({'fill-opacity': 0}, {'line-opacity': 0});
  const opaque = await draw({}, {});
  const actual = await draw(
    {'fill-layer-opacity': FILL.opacity},
    {'line-layer-opacity': LINE.opacity}
  );

  const pixels = {fill: [] as number[], line: [] as number[]};
  const wrongPixels: string[] = [];
  for (let i = 0; i < actual.length; i += 4) {
    const hasColor = (color: ArrayLike<number>) => [0, 1, 2].every(c => opaque[i + c] === color[c]);
    const [isFill, isLine] = [hasColor(FILL.color), hasColor(LINE.color)];
    // Antialiasing mixes the colors at the edges of a feature.
    if (!isFill && !isLine && !hasColor(without.subarray(i, i + 3))) {
      continue;
    }
    if (isFill || isLine) {
      pixels[isFill ? 'fill' : 'line'].push(i / 4);
    }
    const {color, opacity} = isFill ? FILL : isLine ? LINE : {color: [0, 0, 0], opacity: 0};
    const expected = color.map((value, c) => without[i + c] * (1 - opacity) + value * opacity);
    if (expected.some((value, c) => Math.abs(actual[i + c] - value) > 4)) {
      const place = `${(i / 4) % SIZE}, ${Math.floor(i / 4 / SIZE)}`;
      wrongPixels.push(`${place}: ${actual.subarray(i, i + 3)}, and not ${expected}`);
    }
  }
  expect(pixels.fill.length, 'pixels of the fills').toBeGreaterThan(500 * places.length);
  expect(pixels.line.length, 'pixels of the lines').toBeGreaterThan(150 * places.length);
  expect(wrongPixels.length, wrongPixels.slice(0, 3).join('; ')).toBe(0);
  return pixels;
}

/** Expects that a fill with an opacity has the same color in all pixels of a globe with many tiles. */
export async function expectNoGapsOnGlobe(render: Render, pixelRatio: number): Promise<void> {
  const layer: TestLayer = {
    id: 'fill',
    type: 'fill',
    features: [],
    // Where two tiles draw, the texture has 0.75 of the color, and not 0.5.
    paint: {
      'fill-color': '#000000',
      'fill-antialias': false,
      'fill-opacity': 0.5,
      'fill-layer-opacity': 0.5
    }
  };
  const sources = {fill: {type: 'geojson', data: box(-70, -70, 70, 70), buffer: 4}};
  const image = await render([createBasemap([layer], {mode: 'globe', sources})], {
    // The place of a viewport can be between two pixels.
    view: new GlobeView({
      id: 'opacity-inside',
      resolution: 10,
      ...{x: 20.4, y: 10.7, width: 80.5, height: 90.3}
    }),
    viewState: {longitude: 22.5, latitude: 41, zoom: 3, bearing: 30},
    pixelRatio
  });
  expect(image.width).toBe(SIZE * pixelRatio);
  const wrongPixels: string[] = [];
  for (let y = 13; y < 99; y++) {
    for (let x = 23; x < 99; x++) {
      const index = Math.floor(y * pixelRatio) * image.width + Math.floor(x * pixelRatio);
      // A quarter of black on white. A gap is 255, and two tiles are 159.
      if (Math.abs(image.data[4 * index] - 191) > 2) {
        wrongPixels.push(`${x}, ${y}`);
      }
    }
  }
  expect(wrongPixels).toEqual([]);
}

/**
 * Lets a test fail when the device reports an error. WebGPU reports a call that is not valid, and drops
 * the commands of that frame.
 */
export function failOnDeviceErrors(): void {
  let reportError: MockInstance<Device['reportError']>;
  beforeEach(() => {
    reportError = vi.spyOn(Device.prototype, 'reportError');
  });
  afterEach(() => {
    const messages = reportError.mock.calls.map(([{message}]) => message);
    reportError.mockRestore();
    expect(messages).toEqual([]);
  });
}

/** Registers the tests of the opacity of a whole layer that run on both GPU backends. */
export function defineLayerOpacityTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe(`${deviceType}: the opacity of a whole layer`, () => {
    failOnDeviceErrors();

    // The features are in one tile: on WebGPU, each tile needs pipelines of its own, and a software GPU
    // compiles them slowly.
    test('draws at the ground, in the order of the style, in each of two views', async () => {
      const [longitude, latitude] = [5.6, 5.6];
      const half = SIZE / 2;
      const at = (west: number, south: number, east: number, north: number) =>
        box(longitude + west, latitude + south, longitude + east, latitude + north);
      // A deck.gl layer below: a surface 1 km below the ground, and a box that hides the lines in the
      // pitched view. The software renderer cannot tell surfaces apart that are closer than this.
      const inserted = new SolidPolygonLayer({
        id: 'inserted',
        data: [
          {feature: at(-4, -4, 4, 4), height: -1000},
          {feature: at(-0.3, -1.25, 0.3, -1), height: 50_000}
        ],
        extruded: true,
        getPolygon: ({feature}: any) => feature.geometry.coordinates,
        getElevation: ({height}: any) => height,
        getFillColor: [160, 200, 255]
      });
      const above: TestLayer = {
        id: 'above',
        type: 'fill',
        features: [at(-0.1, 0.25, 0.1, 0.45)],
        paint: {'fill-color': '#000000'}
      };
      const camera = {longitude, latitude, zoom: ZOOM};
      const twoViews: OpacityView = {
        name: 'two views',
        places: [[longitude, latitude]],
        view: () => [
          new MapView({id: 'flat', width: half}),
          new MapView({id: 'pitched', x: half, width: half})
        ],
        viewState: {flat: camera, pitched: {...camera, pitch: 60}},
        props: {insertLayers: [{beforeId: 'fill', layers: [inserted]}]}
      };
      const {fill, line} = await expectDrawnOnce(render, twoViews, [above]);
      const [flat, pitched] = [false, true].map(
        isPitched => (pixel: number) => pixel % SIZE >= half === isPitched
      );
      expect(fill.filter(pitched).length, 'fill pixels of the pitched view').toBeGreaterThan(200);
      expect(line.filter(pitched).length, 'line pixels of the pitched view').toBeGreaterThan(50);
      expect(line.filter(pitched).length).toBeLessThan(0.5 * line.filter(flat).length);
    });

    // The texture has the pixels of the canvas, where the tiles of a globe end at their edges.
    test('has no gaps between the tiles of a globe', () => expectNoGapsOnGlobe(render, 1.5));
  });
}
