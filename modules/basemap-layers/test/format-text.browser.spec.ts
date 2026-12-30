// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';

// Draws a label with a `format` expression on WebGL and WebGPU, on a map and on a globe, at a point
// and along a line. The second section has twice the size and a color of its own.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const SIZE = 256;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/**
 * The style of one label in the middle of a tile, whose second section is `scale` times as large as the first.
 */
function getStyle(placement: 'point' | 'line-center', scale: number): any {
  const geometry =
    placement === 'point'
      ? {type: 'Point', coordinates: [45, 30]}
      : {type: 'LineString', coordinates: [[10, 30], [80, 30]]};
  return {
    version: 8,
    sources: {label: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'label',
        type: 'symbol',
        source: 'label',
        layout: {
          'text-field': [
            'format',
            'HHH',
            {'text-color': '#ff0000'},
            'HHH',
            {'font-scale': scale, 'text-color': '#00ff00'}
          ],
          'text-size': 16,
          'symbol-placement': placement
        }
      }
    ]
  };
}

/** The height and the first column of the ink of the red and of the green channel. */
function getInk({data}: ImageData): {height: number; left: number}[] {
  return [0, 1].map(channel => {
    let top = SIZE;
    let bottom = -1;
    let left = SIZE;
    for (let i = 0; i < SIZE * SIZE; i++) {
      if (data[i * 4 + channel] > 128) {
        top = Math.min(top, Math.floor(i / SIZE));
        bottom = Math.max(bottom, Math.floor(i / SIZE));
        left = Math.min(left, i % SIZE);
      }
    }
    return {height: bottom - top + 1, left};
  });
}

/** Renders until both sections are drawn and the frame stays the same. */
async function render(mode: 'map' | 'globe', style: any): Promise<{height: number; left: number}[]> {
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
    layers: [new BasemapLayer({id: 'basemap', mode, style})],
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
    const ink = frame ? getInk(frame) : [];
    const key = JSON.stringify(ink);
    same = ink.length && ink.every(({height}) => height > 0) && key === last ? same + 1 : 0;
    last = key;
    // Labels fade in for 300 ms.
    if (same > 10) {
      return ink;
    }
  }
  throw new Error(`Timed out rendering: ${last}`);
}

test.each([
  ['map', 'point'],
  ['map', 'line-center'],
  ['globe', 'point'],
  ['globe', 'line-center']
] as const)('draws the sizes and the colors of sections on a %s, with %s placement', async (mode, placement) => {
  const [red, green] = await render(mode, getStyle(placement, 2));
  expect(green.height / red.height).toBeGreaterThan(1.75);
  expect(green.height / red.height).toBeLessThan(2.25);
  // The sections follow each other.
  expect(green.left).toBeGreaterThan(red.left + 2 * red.height);
});
