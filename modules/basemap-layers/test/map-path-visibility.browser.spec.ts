// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, Layer, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

/** Lines across each tile, a water polygon with an implicit outline and a building. */
async function tileFeatures(url: string) {
  return [
    ...[0.25, 0.5].map((v, row) => ({
      type: 'Feature',
      properties: {layerName: 'road', owner: url, row},
      geometry: {type: 'LineString', coordinates: [[-0.1, v], [1.1, v + 0.2]]}
    })),
    {
      type: 'Feature',
      properties: {layerName: 'water', owner: url, row: 2},
      geometry: {type: 'Polygon', coordinates: [[[0.6, 0.6], [0.95, 0.6], [0.95, 0.95], [0.6, 0.95], [0.6, 0.6]]]}
    },
    {
      type: 'Feature',
      properties: {layerName: 'building', owner: url, row: 3},
      geometry: {type: 'Polygon', coordinates: [[[0.1, 0.6], [0.3, 0.6], [0.3, 0.8], [0.1, 0.8], [0.1, 0.6]]]}
    }
  ];
}

/** The layers in `hidden` have `visibility: none`. */
function style(hidden: string[] = []) {
  const layers = [
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water',
      paint: {'fill-color': '#2266cc', 'fill-opacity': 0.5}},
    {id: 'street', type: 'line', source: 'tiles', 'source-layer': 'road',
      paint: {'line-color': '#cc2233', 'line-opacity': 0.6,
        'line-width': ['interpolate', ['linear'], ['zoom'], 3, 6, 5, 10]}},
    {id: 'building-3d', type: 'fill-extrusion', source: 'tiles', 'source-layer': 'building',
      paint: {'fill-extrusion-color': '#888844', 'fill-extrusion-height': 150_000}}
  ];
  return {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: layers.map(layer => hidden.includes(layer.id) ? {...layer, layout: {visibility: 'none'}} : layer)
  };
}

function basemap(hidden: string[] = []) {
  return new BasemapLayer({id: 'basemap', mode: 'map', pickable: true, fetch: tileFeatures, style: style(hidden)});
}

/** A deck of 512 by 256 pixels at zoom 4: it shows two tiles across. */
function openDeck(longitude: number, pitch = 0) {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 512, height: 256, minLayers: 2});
  deck = new Deck({
    parent, width: 512, height: 256, useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    views: new MapView({id: 'map', repeat: false}),
    viewState: {longitude, latitude: 0, zoom: 4, pitch},
    layers: [basemap()], ...wait.deckProps, onError: error => wait.fail(error),
    onBeforeRender: () => drawLayer.mockClear()
  });
  const close = () => {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  };
  return {deck, wait, close};
}

// The test makes no picks: each draw of a layer is a draw to the screen.
const drawLayer = vi.spyOn(Layer.prototype, '_drawLayer');
afterEach(() => drawLayer.mockClear());

/** The street draws of the last frame: a shared path batch, or a layer for each tile. */
function streetDraws() {
  return (drawLayer.mock.contexts as Layer[]).filter(layer => layer.id.includes('"street"'))
    .map(layer => layer.id.includes('-map-path-') ? 'batch' : 'tile').sort();
}

/** The pixels that differ by more than 2 in a channel. */
function countDifferences(a: ImageData, b: ImageData) {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    for (let c = 0; c < 4; c++) {
      if (Math.abs(a.data[i + c] - b.data[i + c]) > 2) {
        count++;
        break;
      }
    }
  }
  return count;
}

test('hidden tiles from before a style change do not stop the shared street paths', async () => {
  const panned = openDeck(20, 40);
  let image: ImageData;
  try {
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    expect(streetDraws()).toEqual(['batch']);
    // Tile 9 goes out of view. It keeps its street layers for the next time that it is shown.
    panned.deck.setProps({viewState: {longitude: 0, latitude: 0, zoom: 4, pitch: 40}});
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    // Hide the streets and the buildings in the style, then show them again.
    for (const hidden of [['street', 'building-3d'], ['building-3d'], []]) {
      panned.deck.setProps({layers: [basemap(hidden)]});
      await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    }
    expect(streetDraws()).toEqual(['batch']);
    // Tile 6 comes into view and tile 8 goes out of view.
    panned.deck.setProps({viewState: {longitude: -20, latitude: 0, zoom: 4, pitch: 40}});
    image = await panned.wait.waitForStableFrame({frames: 4, timeout: 30_000});
    expect(streetDraws()).toEqual(['batch']);
  } finally {
    panned.close();
  }
  const fresh = openDeck(-20, 40);
  try {
    const expected = await fresh.wait.waitForStableFrame({frames: 4, timeout: 30_000});
    expect(streetDraws()).toEqual(['batch']);
    expect(countDifferences(image, expected)).toBe(0);
  } finally {
    fresh.close();
  }
}, 120_000);
