// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterAll, afterEach, beforeAll, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {addPageFonts} from './page-fonts';

// Draws labels whose characters the browser's fonts draw, in a style with `glyphs`, on WebGL and
// WebGPU, on a map and on a globe, at a point and along a line.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const SIZE = 256;
const TEXT_SIZE = 24;
const RANGE_URL = new URL(
  './reference-render/fixtures/tiles.openfreemap.org/fonts/Noto Sans Regular/0-255.pbf',
  import.meta.url
).href;

const VIEWS = [
  ['map', 'point'],
  ['map', 'line-center'],
  ['globe', 'point'],
  ['globe', 'line-center']
] as const;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
let removeFonts: () => void;

beforeAll(async () => {
  // The names of the font with and without `glyphs`.
  removeFonts = await addPageFonts(['Noto Sans Regular', 'Noto Sans']);
});

afterAll(() => removeFonts());

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/** A style with one label in the middle of a tile. */
function getStyle(text: string, placement: 'point' | 'line-center', hasGlyphs = true): any {
  const geometry =
    placement === 'point'
      ? {type: 'Point', coordinates: [45, 30]}
      : {type: 'LineString', coordinates: [[5, 30], [85, 30]]};
  return {
    version: 8,
    ...(hasGlyphs && {glyphs: 'https://glyphs.example.com/{fontstack}/{range}.pbf'}),
    sources: {label: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'label',
        type: 'symbol',
        source: 'label',
        layout: {
          'text-field': ['literal', text],
          'text-font': ['Noto Sans Regular'],
          'text-size': TEXT_SIZE,
          'symbol-placement': placement
        },
        paint: {'text-color': '#ffffff'}
      }
    ]
  };
}

/** The size of the box around the ink, in ems. */
function getInk({data}: ImageData): {width: number; height: number} {
  const [x, y]: [Set<number>, Set<number>] = [new Set(), new Set()];
  for (let i = 0; i < SIZE * SIZE; i++) {
    if (data[i * 4] > 128) {
      x.add(i % SIZE);
      y.add(Math.floor(i / SIZE));
    }
  }
  const [width, height] = [x, y].map(values =>
    values.size ? (Math.max(...values) - Math.min(...values) + 1) / TEXT_SIZE : 0
  );
  return {width, height};
}

/** Renders until the label is drawn and the frame stays the same. */
async function render(mode: 'map' | 'globe', style: any, props: any) {
  deck?.finalize();
  parent?.remove();
  parent = document.createElement('div');
  document.body.append(parent);
  let frame: ImageData | null = null;
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [webgl2Adapter, webgpuAdapter]},
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: mode === 'globe' ? new GlobeView({resolution: 5}) : new MapView(),
    initialViewState: {longitude: 45, latitude: 30, zoom: 2},
    layers: [new BasemapLayer({id: 'basemap', mode, style, ...props})],
    onAfterRender: () => {
      const canvas = document.createElement('canvas');
      canvas.width = SIZE;
      canvas.height = SIZE;
      const context = canvas.getContext('2d')!;
      context.drawImage(deck!.getCanvas()!, 0, 0);
      frame = context.getImageData(0, 0, SIZE, SIZE);
    }
  });
  let last = '';
  let same = 0;
  for (let i = 0; i < 200; i++) {
    await new Promise(resolve => setTimeout(resolve, 50));
    if ((deck as any).layerManager) {
      deck.redraw('read');
    }
    const ink = frame ? getInk(frame) : {width: 0, height: 0};
    const key = JSON.stringify(ink);
    same = ink.width > 0 && key === last ? same + 1 : 0;
    last = key;
    // Labels fade in for 300 ms.
    if (same > 10) {
      return ink;
    }
  }
  throw new Error(`Timed out rendering: ${last}`);
}

test.each(VIEWS)(
  'draws the characters of ranges that fail to load on a %s, with %s placement',
  async (mode, placement) => {
    const requests: string[] = [];
    const errors: any[] = [];
    let hasLatin = true;
    const props = {
      loadOptions: {
        fetch: async (url: string) => {
          const range = url.split('/').at(-1)!;
          requests.push(range);
          return hasLatin && range === '0-255.pbf'
            ? fetch(RANGE_URL)
            : new Response(null, {status: 404});
        }
      },
      onError: (error: any) => {
        errors.push(error);
        return true;
      }
    };
    const latin = await render(mode, getStyle('HH', placement), props);
    const emoji = await render(mode, getStyle('H🙂H', placement), props);
    expect(emoji.width).toBeGreaterThan(latin.width + 0.8);
    expect(requests).toEqual(['0-255.pbf', '0-255.pbf', '128512-128767.pbf']);
    expect(errors.map(({kind, status}) => [kind, status])).toEqual([['glyphs', 404]]);

    // Without any glyphs, the labels are as large.
    hasLatin = false;
    const local = await render(mode, getStyle('HH', placement), props);
    expect(Math.abs(local.width - latin.width)).toBeLessThan(0.25);
    expect(Math.abs(local.height - latin.height)).toBeLessThan(0.15);
    expect(errors).toHaveLength(2);
  }
);

test.each([
  ['map', 'point', true],
  ['map', 'line-center', false],
  ['globe', 'point', false],
  ['globe', 'line-center', true]
] as const)(
  'draws an emoji sequence as one shape on a %s, with %s placement, with glyphs: %s',
  async (mode, placement, hasGlyphs) => {
    const props = {
      loadOptions: {fetch: async () => new Response(null, {status: 404})},
      onError: () => true
    };
    const getWidth = async (text: string) =>
      (await render(mode, getStyle(text, placement, hasGlyphs), props)).width;
    const sequence = await getWidth('H👨‍👩‍👧H');
    const characters = await getWidth('H👨👩👧H');
    // Three emoji, and one.
    expect(characters - sequence).toBeGreaterThan(1.6);
    expect(sequence).toBeGreaterThan(2);
  }
);
