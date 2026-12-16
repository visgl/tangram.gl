// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {CompositeLayer, Deck, type Layer, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

function countBatches(layer: Layer): number {
  if (layer.id.includes('-map-path-')) return 1;
  if (!(layer instanceof CompositeLayer)) return 0;
  return layer.getSubLayers().reduce((total, child) => total + countBatches(child), 0);
}

test('a shared path returns the original feature in each of four tiles', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 256, minLayers: 2});
  const layer = new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    pickable: true,
    fetch: async (url: string) => [0.125, 0.875].map((v, row) => ({
      type: 'Feature',
      properties: {layerName: 'road', owner: url, row},
      geometry: {type: 'LineString', coordinates: [[0, v], [1, v]]}
    })),
    style: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [{
        id: 'street', type: 'line', source: 'tiles', 'source-layer': 'road',
        paint: {'line-color': '#cc2233', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 6, 5, 10]}
      }]
    }
  });
  try {
    deck = new Deck({
      parent, width: 256, height: 256, useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new MapView({id: 'map', repeat: false}),
      initialViewState: {longitude: 0, latitude: 0, zoom: 4},
      layers: [layer], ...wait.deckProps, onError: error => wait.fail(error)
    });
    await wait.waitForStableFrame({frames: 4, timeout: 30_000});
    expect(countBatches(layer)).toBe(1);
    // The equator and prime meridian meet at the corner of tiles 7 and 8.
    for (const x of [64, 192]) {
      for (const y of [64, 192]) {
        const hit = await deck.pickObjectAsync({x, y});
        const owner = `https://tiles.example.com/4/${x < 128 ? 7 : 8}/${y < 128 ? 7 : 8}.mvt`;
        expect(hit?.object?.properties).toMatchObject({owner, row: y < 128 ? 1 : 0});
        expect(hit).toMatchObject({
          basemapFeature: {source: 'tiles', sourceLayer: 'road', styleLayerId: 'street'}
        });
      }
    }
  } finally {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  }
}, 60_000);

function getPathModel(layer: Layer): ReturnType<Layer['getModels']>[number] | undefined {
  if (layer instanceof CompositeLayer) {
    for (const child of layer.getSubLayers()) {
      const model = getPathModel(child);
      if (model) return model;
    }
  }
  return layer.id.endsWith('-linestrings') ? layer.getModels()[0] : undefined;
}

test('a line group updates the same model when a style enters and leaves the group', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 256, minLayers: 2});
  const viewState = {longitude: 11.25, latitude: -11.1784, zoom: 4.1};
  const sections = [
    {id: 'first', end: 0.95, start: 0.05, color: '#ff0000'},
    {id: 'middle', end: 0.66, start: 0.05, color: '#00ff00', minzoom: 4.2},
    {id: 'last', end: 0.95, start: 0.52, color: '#0000ff'}
  ];
  const layer = new BasemapLayer({
    id: 'basemap', mode: 'map', pickable: true,
    fetch: async () => sections.map(({id, start, end}) => ({
      type: 'Feature',
      properties: {layerName: 'road', section: id},
      geometry: {type: 'LineString', coordinates: [[start, 0.5], [end, 0.5]]}
    })),
    style: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: sections.map(({id, color, minzoom}) => ({
        id, minzoom, type: 'line', source: 'tiles', 'source-layer': 'road',
        filter: ['==', ['get', 'section'], id],
        paint: {'line-color': color, 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 8, 5, 12]}
      }))
    }
  });
  try {
    deck = new Deck({
      parent, width: 256, height: 256, useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new MapView({id: 'map', repeat: false}), viewState,
      layers: [layer], ...wait.deckProps, onError: error => wait.fail(error)
    });
    const initial = await wait.waitForStableFrame({frames: 4, timeout: 30_000});
    const model = getPathModel(layer);
    expect(model).toBeDefined();
    const check = async (frame: ImageData, firstId: string, firstColor: number[]) => {
      for (const [x, id, color] of [[64, firstId, firstColor], [192, 'last', [0, 0, 255, 255]]] as const) {
        const offset = 4 * (128 * frame.width + x);
        expect([...frame.data.slice(offset, offset + 4)]).toEqual(color);
        const hit = await deck!.pickObjectAsync({x, y: 128});
        expect(hit).toMatchObject({
          object: {properties: {section: id}}, basemapFeature: {styleLayerId: id, sourceLayer: 'road'}
        });
      }
      expect(getPathModel(layer) === model).toBe(true);
    };
    await check(initial, 'first', [255, 0, 0, 255]);
    deck.setProps({viewState: {...viewState, zoom: 4.3}});
    await check(await wait.waitForStableFrame({frames: 4, timeout: 30_000}), 'middle', [0, 255, 0, 255]);
    deck.setProps({viewState});
    await check(await wait.waitForStableFrame({frames: 4, timeout: 30_000}), 'first', [255, 0, 0, 255]);
  } finally {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  }
}, 60_000);
