// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {expect, test} from 'vitest';
import type {FillTile} from '../src/fill-ranges';
import {PersistentFillLayer} from '../src/persistent-fill-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

function tile(x: number): FillTile {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
  return {
    tile: {id: String(x), index: {x, y: 1, z: 2}},
    data: [{}, {geometry: {type: 'Polygon', coordinates: [ring]}}],
    color: [200, 20, 0, 255],
    visible: true,
    version: {}
  };
}

function fill(data: FillTile[]) {
  return new PersistentFillLayer({
    id: 'land', data, styleLayerIds: ['land'], styleLayerIndex: 0,
    coordinateSystem: 'cartesian', pickable: true
  });
}

// The sample contains a row number. deck.gl can ask the drawn instance to decode that
// number after a different layer with the same id has received the buffers.
test('a delayed fill pick keeps its feature and tile after slot reuse and finalization', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 128});
  const ready = () => wait.waitForStableFrame({frames: 2, timeout: 10_000});
  const a = tile(1), b = tile(2), c = tile(3);
  const first = fill([a, b]);
  const second = fill([b, c]);
  const replacement = tile(3);
  const third = fill([b, replacement]);
  const decode = (layer: PersistentFillLayer, index: number) => layer.getPickingInfo({
    info: {layer, index, picked: true, color: null, x: 64, y: 64, pixelRatio: 1},
    mode: 'query',
    sourceLayer: null
  });
  try {
    deck = new Deck({
      parent, width: 128, height: 128, useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new MapView({id: 'map', repeat: false}),
      initialViewState: {longitude: -45, latitude: 40, zoom: 2},
      layers: [first], ...wait.deckProps, onError: error => wait.fail(error)
    });
    await ready();
    const picked = await deck.pickObjectAsync({x: 64, y: 64});
    expect(picked?.object).toBe(a.data[1]);
    expect(picked?.index).toBe(1);
    deck.setProps({layers: [second]});
    await ready();
    // Tile C takes A's two slots. B keeps its original slots.
    expect(decode(second, 1).object).toBe(c.data[1]);
    expect(decode(second, 3).object).toBe(b.data[1]);
    expect(decode(first, 1)).toMatchObject({tile: a.tile, index: 1});
    expect(decode(first, 1).object).toBe(a.data[1]);
    deck.setProps({layers: [third]});
    await ready();
    expect(decode(third, 1).object).toBe(replacement.data[1]);
    expect(decode(second, 1).object).toBe(c.data[1]);
    deck.finalize();
    deck = undefined;
    expect(decode(first, 1).object).toBe(a.data[1]);
    expect(decode(third, 1).object).toBe(replacement.data[1]);
  } finally {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  }
}, 45_000);
