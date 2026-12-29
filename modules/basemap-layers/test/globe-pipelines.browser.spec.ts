// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// On WebGPU, the depth bias is a part of the render pipeline, and the deck.gl default bias changes
// with the layer index. The flat layers of a globe share one bias, so that a style with more layers
// does not compile more pipelines.

import {Deck, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 256;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 3});

function cleanup() {
  stableFrames.cancel();
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
}

afterEach(cleanup);

/** The same land and road in each tile, in tile-local coordinates. */
const TILE = [
  {
    type: 'Feature',
    properties: {layerName: 'land'},
    geometry: {type: 'Polygon', coordinates: [[[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]]]}
  },
  {
    type: 'Feature',
    properties: {layerName: 'road'},
    geometry: {type: 'LineString', coordinates: [[0, 0.5], [1, 0.5]]}
  }
];

/** Draws `count` pairs of a fill and a line layer on a globe. Returns the render pipelines created. */
async function countPipelines(count: number): Promise<number> {
  cleanup();
  // A fill between two lines, so that the layers do not draw in one batch.
  const layers = Array.from({length: count}, (_, index) => [
    {id: `land-${index}`, type: 'fill', 'source-layer': 'land', paint: {'fill-color': '#d8e8c8'}},
    {id: `road-${index}`, type: 'line', 'source-layer': 'road', paint: {'line-color': '#888888', 'line-width': 2}}
  ]).flat();
  parent = document.createElement('div');
  document.body.append(parent);
  const frame = stableFrames.waitForStableFrame({frames: 5, timeout: 25_000});
  let created = () => 0;
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => {
      expect(device.type).toBe(deviceType);
      const {count: before} = device.statsManager.getStats('GPU Resource Counts').get('RenderPipelines Created');
      created = () =>
        device.statsManager.getStats('GPU Resource Counts').get('RenderPipelines Created').count - before;
    },
    views: new GlobeView({id: 'globe'}),
    viewState: {longitude: 0, latitude: 0, zoom: 3},
    layers: [
      new BasemapLayer({
        id: 'basemap',
        fetch: async () => TILE,
        style: {
          version: 8,
          sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
            ...layers.map(layer => ({...layer, source: 'tiles'}))
          ]
        } as any
      })
    ],
    ...stableFrames.deckProps,
    onError: error => stableFrames.fail(error)
  });
  await frame;
  return created();
}

test(`more flat style layers need no more render pipelines on a globe, on ${deviceType}`, async () => {
  const few = await countPipelines(2);
  expect(few).toBeGreaterThan(0);
  // The background of the north pole is depth-tested and draws last, so it keeps the bias of its layer
  // index. It makes one pipeline for each number of tiles (one to four) that a frame of the load has.
  expect(await countPipelines(8)).toBeLessThanOrEqual(few + 3);
}, 60_000);
