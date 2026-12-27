// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {afterEach, describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {getStyleSubLayers} from './geometry-layers';
import {createStableFrameWait} from './stable-frame';

// Consecutive fill and line style layers drawn as one sublayer draw the same pixels as when each
// draws alone. A symbol layer without features between two style layers keeps them apart. The
// fills have no antialiasing outline: a fill with an outline always draws alone.

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 256;

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const stableFrames = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 2});

function cleanup() {
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
  stableFrames.cancel();
}

afterEach(cleanup);

const ring = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0]
];

/** Each tile holds overlapping polygons and crossing lines, in tile-local coordinates. */
const fetchTile = async () => [
  {
    type: 'Feature',
    properties: {layerName: 'land', kind: 'park'},
    geometry: {type: 'Polygon', coordinates: [ring(0.1, 0.1, 0.6, 0.6)]}
  },
  {
    type: 'Feature',
    properties: {layerName: 'land', kind: 'water'},
    geometry: {type: 'Polygon', coordinates: [ring(0.4, 0.4, 0.9, 0.9)]}
  },
  ...[0.2, 0.5, 0.8].map((v, index) => ({
    type: 'Feature',
    properties: {layerName: 'road', rank: index},
    geometry: {
      type: 'LineString',
      coordinates: [
        [0.05, v],
        [0.95, 1 - v]
      ]
    }
  }))
];

const STYLE_LAYERS = [
  {
    id: 'park',
    type: 'fill',
    'source-layer': 'land',
    filter: ['==', ['get', 'kind'], 'park'],
    paint: {'fill-color': '#33aa33', 'fill-antialias': false}
  },
  {
    id: 'water',
    type: 'fill',
    'source-layer': 'land',
    filter: ['==', ['get', 'kind'], 'water'],
    paint: {'fill-color': '#3366ff', 'fill-opacity': 0.7, 'fill-antialias': false}
  },
  {
    id: 'casing',
    type: 'line',
    'source-layer': 'road',
    paint: {'line-color': '#222222', 'line-width': 9}
  },
  {
    id: 'road',
    type: 'line',
    'source-layer': 'road',
    paint: {
      'line-color': ['match', ['get', 'rank'], 0, '#ffcc00', '#ffffff'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3, 6, 7]
    }
  },
  {
    id: 'rail',
    type: 'line',
    'source-layer': 'road',
    paint: {'line-color': '#aa0000', 'line-width': 2, 'line-dasharray': [2, 2]}
  }
];

/** The style, with a symbol layer without features after each style layer when `apart`. */
function style(apart: boolean) {
  const layers = STYLE_LAYERS.flatMap(layer => [
    {...layer, source: 'tiles'},
    ...(apart
      ? [
          {
            id: `apart-${layer.id}`,
            type: 'symbol',
            source: 'tiles',
            'source-layer': 'none',
            layout: {'text-field': 'x'}
          }
        ]
      : [])
  ]);
  return {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      ...layers
    ]
  } as any;
}

/** Resolves with the frame drawn once every sublayer has loaded and the frame stops changing. */
function nextFrame(): Promise<ImageData> {
  return stableFrames.waitForStableFrame({
    frames: 5,
    isSame: (a, b) => countDifferent(a, b) === 0,
    timeout: 30_000
  });
}

async function render(
  apart: boolean,
  repeat: boolean
): Promise<{image: ImageData; sublayers: number; fillStyles: string[]; lineStyles: string[][]}> {
  cleanup();
  parent = document.createElement('div');
  document.body.append(parent);
  const frame = nextFrame();
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: new MapView({id: 'map', repeat}),
    viewState: {longitude: 0, latitude: 0, zoom: 4.6} as any,
    layers: [new BasemapLayer({id: 'basemap', mode: 'map', fetch: fetchTile, style: style(apart)})],
    ...stableFrames.deckProps,
    onError: error => {
      throw error;
    }
  });
  const image = await frame;
  const layers = getStyleSubLayers((deck as any).layerManager.getLayers() as any[]);
  const sublayers = layers.filter(layer => layer.constructor.layerName === 'StyledGeoJsonLayer').length;
  const fillStyles = layers
    .filter(layer => layer.constructor.layerName === 'PersistentFillLayer')
    .map(layer => layer.props.styleLayerIds[0]);
  const lineStyles = layers
    .filter(layer => layer.constructor.layerName === 'StyledGeoJsonLayer' && layer.props.stroked)
    .map(layer => layer.props.styleLayerIds);
  return {image, sublayers, fillStyles, lineStyles};
}

function countDifferent(a: ImageData, b: ImageData): number {
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (
      Math.abs(a.data[i] - b.data[i]) > 2 ||
      Math.abs(a.data[i + 1] - b.data[i + 1]) > 2 ||
      Math.abs(a.data[i + 2] - b.data[i + 2]) > 2
    ) {
      count++;
    }
  }
  return count;
}

describe('style layers drawn in one sublayer', () => {
  test('draw the same pixels as when each draws alone, in fewer sublayers', async () => {
    // World repetition keeps the per-tile fill path. This view fits within a single world.
    const apart = await render(true, true);
    const batched = await render(false, true);
    expect(apart.fillStyles).toEqual([]);
    expect(batched.fillStyles).toEqual([]);
    // WebGPU keeps the dashed rail in its own attribute batch. The other lines share zoom paint.
    const batchesPerTile = deviceType === 'webgpu' ? 3 : 2;
    expect(apart.sublayers).toBe(20);
    expect(batched.sublayers).toBe(4 * batchesPerTile);
    expect(countDifferent(batched.image, apart.image)).toBe(0);
  }, 60_000);

  test('one map fill per style draws the same pixels across four tiles', async () => {
    const reference = await render(true, true);
    const apart = await render(true, false);
    const batched = await render(false, false);
    expect(apart.fillStyles).toEqual(['park', 'water']);
    expect(batched.fillStyles).toEqual(['park', 'water']);
    if (deviceType === 'webgpu') {
      // Static attributes stay on each tile. Only the casing and the road combine within a tile.
      expect(apart.lineStyles).toEqual(['casing', 'road', 'rail'].flatMap(id => Array(4).fill([id])));
      expect(apart.sublayers).toBe(12);
      expect(batched.lineStyles).toEqual([
        ...Array(4).fill(['casing', 'road']), ...Array(4).fill(['rail'])
      ]);
      expect(batched.sublayers).toBe(8);
    } else {
      // The casing and rail each share one draw. The road color depends on the feature.
      expect(apart.lineStyles).toEqual([
        ['casing'], ['road'], ['road'], ['road'], ['road'], ['rail']
      ]);
      expect(apart.sublayers).toBe(6);
      expect(batched.sublayers).toBe(4);
    }
    expect(countDifferent(apart.image, reference.image)).toBe(0);
    expect(countDifferent(batched.image, reference.image)).toBe(0);
  }, 90_000);
});
