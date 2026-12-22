// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {ScatterplotLayer} from '@deck.gl/layers';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;
const SIZE = 256;

/**
 * The dashed casing and railway lines of the OpenFreeMap light styles, at zoom 14.
 * Each line style has its own color, so that the test can count each one.
 */
const STYLE = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {
      id: 'highway_major_casing', type: 'line', source: 'tiles', 'source-layer': 'road',
      layout: {'line-cap': 'butt', 'line-join': 'miter'},
      paint: {
        'line-color': 'rgb(0, 160, 0)', 'line-dasharray': [12, 0],
        'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 10, 3, 20, 23]
      }
    },
    {
      id: 'railway', type: 'line', source: 'tiles', 'source-layer': 'rail',
      layout: {'line-join': 'round'},
      paint: {'line-color': 'rgb(0, 0, 200)', 'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 13, 3, 20, 7]}
    },
    {
      id: 'railway_dashline', type: 'line', source: 'tiles', 'source-layer': 'rail',
      layout: {'line-join': 'round'},
      paint: {
        'line-color': 'rgb(200, 0, 200)', 'line-dasharray': [3, 3],
        'line-width': ['interpolate', ['exponential', 1.3], ['zoom'], 13, 2, 20, 6]
      }
    }
  ]
};

// A deck.gl TerrainExtension adds three inter-stage variables to every layer, the basemap's too.
test('dashed casing and railway lines draw next to a deck.gl terrain layer', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  const errors: string[] = [];
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: SIZE, minLayers: 3});
  const basemap = new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    fetch: async () => [
      {type: 'Feature', properties: {layerName: 'road'},
        geometry: {type: 'LineString', coordinates: [[0, 0.65], [0.6, 0.95], [1, 0.75]]}},
      {type: 'Feature', properties: {layerName: 'rail'},
        geometry: {type: 'LineString', coordinates: [[0, 0.8], [0.6, 0.55], [1, 0.9]]}}
    ],
    style: STYLE as any
  });
  const point = new ScatterplotLayer({
    id: 'point',
    data: [[0, 0]],
    getPosition: (position: number[]) => position as [number, number],
    getFillColor: [255, 0, 0],
    radiusUnits: 'pixels',
    getRadius: 6,
    extensions: [new TerrainExtension()]
  });
  try {
    deck = new Deck({
      parent, width: SIZE, height: SIZE, useDevicePixels: false,
      deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
      onDeviceInitialized: device => {
        expect(device.type).toBe(deviceType);
        (device as any).handle?.addEventListener?.('uncapturederror', (event: any) => {
          errors.push(String(event.error?.message));
        });
      },
      views: new MapView({id: 'map', repeat: false}),
      initialViewState: {longitude: 0, latitude: 0, zoom: 14},
      layers: [basemap, point], ...wait.deckProps, onError: error => errors.push(String(error))
    });
    const frame = await wait.waitForStableFrame({frames: 4, timeout: 60_000});
    const counts = {point: 0, casing: 0, railway: 0, railwayDash: 0};
    for (let i = 0; i < frame.data.length; i += 4) {
      const [r, g, b] = [frame.data[i], frame.data[i + 1], frame.data[i + 2]];
      if (r > 200 && g < 60 && b < 60) counts.point++;
      else if (g > 120 && r < 60 && b < 60) counts.casing++;
      else if (b > 150 && r < 60 && g < 60) counts.railway++;
      else if (r > 150 && b > 150 && g < 60) counts.railwayDash++;
    }
    expect(errors).toEqual([]);
    // The deck.gl layer and each of the three basemap line styles draw.
    expect(counts.point).toBeGreaterThan(50);
    expect(counts.casing).toBeGreaterThan(400);
    expect(counts.railway).toBeGreaterThan(100);
    expect(counts.railwayDash).toBeGreaterThan(50);
  } finally {
    deck?.finalize();
    parent.remove();
  }
}, deviceType === 'webgpu' ? 120_000 : 60_000);
