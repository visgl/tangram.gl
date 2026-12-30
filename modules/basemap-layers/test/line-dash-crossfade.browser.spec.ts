// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Compares the dashes of a line with those of MapLibre GL JS, at rest and while they fade between two integer zooms. */

import {Deck, type Layer, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {vectorTile} from './backend-paint-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

// The software GPU of the test lanes draws these frames slowly.
vi.setConfig({testTimeout: 120000});
// The dependency optimizer moves the bundle that MapLibre finds its worker with.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

const SIZE = 256;
const ZOOM = 5;
/** The middle of a tile of zoom 5, in pixels of the world at this zoom. */
const CENTER = [16.5 * 512, 15.5 * 512];
/** Lines in this tile, in pixels from its middle at zoom 5. */
const LINES = [
  [[-64, -20], [64, -20]],
  [[-64, 30], [0, 6], [64, 40]]
];

/** Another pattern at each integer zoom. */
const STEPPED_DASHES = [
  'step', ['zoom'], ['literal', [1, 2]], 5, ['literal', [3, 1]], 6, ['literal', [4, 1, 1, 1]]
];
/**
 * Dashes that a line gets at zoom 5, and dashes that it loses there. The solid line has the period of
 * the dashes, as MapLibre makes the ends of the dashes softer for a shorter one.
 */
const NEW_DASHES = ['step', ['zoom'], ['literal', [3, 0]], 5, ['literal', [2, 1]]];
const OLD_DASHES = ['step', ['zoom'], ['literal', [2, 1]], 5, ['literal', [3, 0]]];
const PAINT = {'line-color': '#000000', 'line-width': 8};

type Style = {layout?: Record<string, unknown>; paint?: Record<string, unknown>};

function toLngLat([x, y]: number[]): [number, number] {
  const world = 512 * 2 ** ZOOM;
  const mercatorY = Math.PI * (1 - (2 * (CENTER[1] + y)) / world);
  return [((CENTER[0] + x) / world) * 360 - 180, (Math.atan(Math.sinh(mercatorY)) * 180) / Math.PI];
}

const FEATURES = LINES.map(line => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'LineString', coordinates: line.map(toLngLat)}
}));

let deck: Deck<any> | null = null;
let map: maplibregl.Map | null = null;
let element: HTMLElement | null = null;

function release(): void {
  deck?.finalize();
  deck = null;
  map?.remove();
  map = null;
  element?.remove();
  element = null;
}

afterEach(release);

const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

/** Adds an element of the size of the view to the page. */
function addElement<T extends 'canvas' | 'div'>(name: T): HTMLElementTagNameMap[T] {
  release();
  const added = document.createElement(name);
  added.style.cssText = `position: absolute; left: 0; top: 0; width: ${SIZE}px; height: ${SIZE}px;`;
  document.body.append(added);
  element = added;
  return added;
}

/** How dark each pixel of a canvas is on white, 0 to 255. */
function getInk(canvas: HTMLCanvasElement): number[] {
  const copy = document.createElement('canvas');
  copy.width = copy.height = SIZE;
  const context = copy.getContext('2d')!;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, SIZE, SIZE);
  context.drawImage(canvas, 0, 0);
  const {data} = context.getImageData(0, 0, SIZE, SIZE);
  return Array.from({length: SIZE * SIZE}, (_, index) => 255 - data[index * 4]);
}

/**
 * Draws the lines with MapLibre GL JS at each zoom in turn. The fade in time takes so long that the
 * last view shows it as it is just after the view crossed an integer zoom. A `fadeDuration` of 0 shows
 * the view after the fade.
 */
async function drawMapLibre(style: Style, zooms: number[], fadeDuration = 1e12): Promise<number[]> {
  const current = new maplibregl.Map({
    container: addElement('div'),
    style: {
      version: 8,
      sources: {lines: {type: 'geojson', data: {type: 'FeatureCollection', features: FEATURES}}},
      layers: [
        {id: 'lines', type: 'line', source: 'lines', ...style, paint: {...PAINT, ...style.paint}}
      ]
    } as any,
    center: toLngLat([0, 0]),
    zoom: zooms[0],
    pixelRatio: 1,
    fadeDuration,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: {preserveDrawingBuffer: true}
  });
  map = current;
  await new Promise(resolve => current.once('idle', resolve));
  for (const zoom of zooms.slice(1)) {
    current.jumpTo({zoom});
    let frames = 0;
    await new Promise<void>(resolve => {
      const onRender = () => {
        if (current.areTilesLoaded() && ++frames > 5) {
          current.off('render', onRender);
          resolve();
        }
      };
      current.on('render', onRender);
      current.triggerRepaint();
    });
  }
  return getInk(current.getCanvas());
}

/** A view of the tile: its zoom, the time in milliseconds, and the zoom of its sublayers if another. */
type TileView = {zoom: number; now?: number; tileZoom?: number};

/** Draws the lines with the sublayers of a tile of `BasemapLayer` in each view in turn. */
async function drawTile(style: Style, views: TileView[]): Promise<number[]> {
  let time = 0;
  const getLayers = ({zoom, tileZoom = zoom}: TileView) =>
    vectorTile(
      {id: 'lines', type: 'line', ...style, paint: {...PAINT, ...style.paint}},
      FEATURES,
      deviceType,
      tileZoom
    ).map((layer: Layer) => layer.clone({lineDashFadeClock: () => time, pickable: true} as any));
  const [longitude, latitude] = toLngLat([0, 0]);
  const canvas = addElement('canvas');
  let frames = 0;
  let ink: number[] = [];
  const current = new Deck({
    canvas,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {
      type: deviceType,
      adapters: [webgl2Adapter, webgpuAdapter],
      webgl: {preserveDrawingBuffer: true}
    },
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: new MapView({id: 'dashes'}),
    viewState: {longitude, latitude, zoom: views[0].zoom},
    layers: getLayers(views[0]),
    onError: error => {
      throw error;
    },
    onAfterRender: () => {
      frames++;
      ink = getInk(canvas);
    }
  });
  deck = current;
  for (const view of views) {
    time = view.now ?? 0;
    current.setProps({viewState: {longitude, latitude, zoom: view.zoom}, layers: getLayers(view)});
    frames = 0;
    // The view can draw some frames before its lines and their pipeline are ready.
    for (let count = 0; count === 0 || frames < 3 || !ink.some(value => value > 200); count++) {
      expect(count, 'frames without a line').toBeLessThan(1000);
      current.redraw('dashes');
      await wait(20);
    }
  }
  return ink;
}

/** The sum of the differences between two frames, as a part of the ink of the first one. */
function getDifference(expected: number[], actual: number[]): number {
  const getSum = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const ink = getSum(expected);
  expect(ink).toBeGreaterThan(255 * SIZE);
  return getSum(expected.map((value, index) => Math.abs(value - actual[index]))) / ink;
}

describe(`${deviceType}: cross-fade of line-dasharray`, () => {
  // The share of the difference on an Apple M1 Max: 0.008 to 0.052.
  test.each([
    ['butt', 'a wide line', 8, [2, 1]],
    ['butt', 'a thin line', 2, [1, 1.5]],
    ['round', 'a wide line', 8, [2, 1]],
    ['round', 'a thin line', 2, [1, 1.5]]
  ])('with %s caps, draws the dashes of %s at rest', async (cap, _name, width, dashes) => {
    const style = {layout: {'line-cap': cap}, paint: {'line-width': width, 'line-dasharray': dashes}};
    const expected = await drawMapLibre(style, [5.9], 0);
    const image = await drawTile(style, [{zoom: 5.9, now: 300}]);
    expect(getDifference(expected, image)).toBeLessThan(0.08);
  });

  test.each([
    ['butt', 'a pattern for each zoom', 'in', 4.9, 5.1, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'in', 4.9, 5.9, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'out', 6.2, 5.1, STEPPED_DASHES],
    ['butt', 'a pattern for each zoom', 'out', 6.2, 5.9, STEPPED_DASHES],
    ['butt', 'one pattern', 'in', 4.9, 5.1, [2, 1]],
    ['butt', 'new dashes', 'in', 4.9, 5.9, NEW_DASHES],
    ['butt', 'old dashes', 'in', 4.9, 5.1, OLD_DASHES],
    ['round', 'a pattern for each zoom', 'in', 4.9, 5.1, STEPPED_DASHES],
    ['round', 'a pattern for each zoom', 'out', 6.2, 5.9, STEPPED_DASHES],
    ['round', 'one pattern', 'out', 6.2, 5.9, [2, 1]]
  ])(
    'with %s caps, mixes %s after a zoom %s from %s to %s',
    async (cap, _name, _direction, before, zoom, dashes) => {
      const style = {layout: {'line-cap': cap}, paint: {'line-dasharray': dashes}};
      const expected = await drawMapLibre(style, [before, zoom]);
      const image = await drawTile(style, [{zoom: before}, {zoom}]);
      expect(getDifference(expected, image)).toBeLessThan(0.08);
    }
  );

  test('shows only the dashes of its integer zoom after the fade', async () => {
    const style = {paint: {'line-dasharray': STEPPED_DASHES}};
    const atRest = await drawTile(style, [{zoom: 5.1, now: 300}]);
    expect(await drawTile(style, [{zoom: 4.9}, {zoom: 5.1}, {zoom: 5.1, now: 300}])).toEqual(atRest);
    expect(getDifference(await drawTile(style, [{zoom: 4.9}, {zoom: 5.1}]), atRest)).toBeGreaterThan(1);
  });

  test('picks the dashes that it mixes', async () => {
    const ink = await drawTile({paint: {'line-dasharray': [2, 2]}}, [{zoom: 4.9}, {zoom: 5.1}]);
    const y = Math.round(SIZE / 2 + LINES[0][0][1] * 2 ** 0.1);
    const row = ink.slice(y * SIZE, (y + 1) * SIZE);
    const picked: number[] = [];
    // The middle of dashes and gaps, without their edges.
    const places = row.flatMap((_, x) => {
      const values = row.slice(Math.max(x - 3, 0), x + 4);
      return x % 4 === 0 && values.every(value => value === row[x]) ? [x] : [];
    });
    for (const x of places) {
      if (await deck!.pickObjectAsync({x, y})) {
        picked.push(x);
      }
    }
    expect(picked.length).toBeGreaterThan(5);
    expect(picked).toEqual(places.filter(x => row[x] > 200));
  });

  test('draws the same mix with the sublayers of the zoom before', async () => {
    // A tile can keep them for some frames after the view crosses an integer zoom.
    const style = {paint: {'line-dasharray': STEPPED_DASHES}};
    for (const [before, zoom, tileZoom] of [[4.9, 5.25, 4], [6.1, 5.75, 6]]) {
      const expected = await drawTile(style, [{zoom: before}, {zoom}]);
      const image = await drawTile(style, [{zoom: before}, {zoom, tileZoom}]);
      expect(getDifference(expected, image)).toBeLessThan(0.01);
    }
  });
});
