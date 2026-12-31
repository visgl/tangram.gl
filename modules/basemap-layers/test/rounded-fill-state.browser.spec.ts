// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, expect, test, vi} from 'vitest';
import {BasemapLayer, registerBasemapProtocol, unregisterBasemapProtocol} from '../src/index';
import {triangulateFillPolygons} from '../src/fill-triangles';
import {setFillWorkerEnabled} from '../src/fill-worker';
import {encodeBoxTile} from './fixtures/mvt-test-tile';
import {createStableFrameWait} from './stable-frame';

// Counts the triangulations. The tile worker cannot load the module with the spies.
vi.mock('../src/fill-triangles', {spy: true});

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const SIZE = 256;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 2});

afterEach(() => {
  deck?.finalize();
  deck = null;
  parent?.remove();
  stableFrames.cancel();
  unregisterBasemapProtocol('roundedstate');
  setFillWorkerEnabled(true);
});

const STYLE = {
  version: 8,
  sources: {
    shapes: {
      type: 'vector',
      tiles: ['roundedstate://tiles/{z}/{x}/{y}.pbf'],
      maxzoom: 0
    }
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'box',
      type: 'fill',
      source: 'shapes',
      'source-layer': 'shapes',
      paint: {
        'fill-rounded-corner-distance': ['step', ['zoom'], 1_000_000, 1, 2_000_000],
        'fill-color': ['case', ['boolean', ['feature-state', 'selected'], false], '#ff0000', '#0000ff']
      }
    }
  ]
};

test('a feature state does not triangulate the rounded corners of a fill again', async () => {
  setFillWorkerEnabled(false);
  const tile = encodeBoxTile([-80, -40, -10, 40]);
  registerBasemapProtocol('roundedstate', async () => ({data: tile.slice()}));
  const createLayer = (selected: boolean) =>
    new BasemapLayer({
      id: 'basemap',
      style: STYLE as any,
      featureState: {shapes: {shapes: {1: {selected}}}}
    });
  const settle = () =>
    stableFrames.waitForStableFrame({
      frames: 10,
      isSame: (a, b) => a.data.every((value, i) => value === b.data[i]),
      timeout: 30_000
    });
  const getColor = (image: ImageData) => {
    const [x, y] = deck!.getViewports()[0].project([-45, 0]);
    const i = (Math.round(y) * SIZE + Math.round(x)) * 4;
    return [...image.data.slice(i, i + 3)];
  };
  parent = document.createElement('div');
  document.body.append(parent);
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    views: new MapView({id: 'map', repeat: false}),
    viewState: {longitude: -45, latitude: 0, zoom: 0} as any,
    layers: [createLayer(false)],
    ...stableFrames.deckProps,
    onError: error => stableFrames.fail(error)
  });
  const count = vi.mocked(triangulateFillPolygons).mock.calls;
  expect(getColor(await settle())).toEqual([0, 0, 255]);
  const first = count.length;
  expect(first).toBeGreaterThan(0);

  deck.setProps({viewState: {longitude: -45, latitude: 0, zoom: 1.2} as any});
  await settle();
  // The arcs of another distance.
  const second = count.length;
  expect(second).toBeGreaterThan(first);

  for (const selected of [true, false, true]) {
    deck.setProps({layers: [createLayer(selected)]});
    expect(getColor(await settle())).toEqual(selected ? [255, 0, 0] : [0, 0, 255]);
  }
  expect(count.length - second).toBe(0);
}, 90_000);
