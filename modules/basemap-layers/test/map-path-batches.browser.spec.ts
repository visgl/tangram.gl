// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {CompositeLayer, Deck, type Layer, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {getPathOwner} from '../src/map-path-batches';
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

test('a shared path draws a round join below line-round-limit as a miter', async () => {
  /** Draws a right angle near the corner of the south-east tile. Returns the drawn pixels. */
  async function countInk(layout: Record<string, unknown>): Promise<number> {
    const parent = document.createElement('div');
    document.body.append(parent);
    let deck: Deck<MapView> | undefined;
    const wait = createStableFrameWait({
      getDeck: () => deck ?? null, width: 256, minLayers: 2, background: '#ffffff'
    });
    const layer = new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      fetch: async () => [{
        type: 'Feature',
        properties: {layerName: 'road'},
        geometry: {type: 'LineString', coordinates: [[0.03, 0.03], [0.12, 0.12], [0.21, 0.03]]}
      }],
      style: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [{
          id: 'street', type: 'line', source: 'tiles', 'source-layer': 'road', layout,
          paint: {'line-color': '#000000', 'line-width': ['interpolate', ['linear'], ['zoom'], 3, 20, 5, 28]}
        }]
      }
    });
    try {
      deck = new Deck({
        parent, width: 256, height: 256, useDevicePixels: false,
        deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
        views: new MapView({id: 'map', repeat: false}),
        initialViewState: {longitude: 0, latitude: 0, zoom: 4},
        layers: [layer], ...wait.deckProps, onError: error => wait.fail(error)
      });
      const image = await wait.waitForStableFrame({frames: 4, timeout: 30_000});
      expect(countBatches(layer)).toBe(1);
      let ink = 0;
      for (let i = 0; i < image.data.length; i += 4) {
        ink += Number(image.data[i] + image.data[i + 1] + image.data[i + 2] < 600);
      }
      return ink;
    } finally {
      wait.cancel();
      deck?.finalize();
      parent.remove();
    }
  }
  const miter = await countInk({'line-join': 'miter'});
  const round = await countInk({'line-join': 'round'});
  const limited = await countInk({'line-join': 'round', 'line-round-limit': 1.5});
  // The line is 24 pixels wide: the miter has 12 * 12 * (1 - pi / 4) = 31 pixels more.
  expect(miter - round).toBeGreaterThanOrEqual(22);
  expect(Math.abs(limited - miter)).toBeLessThanOrEqual(3);
}, 120_000);

/** Lines across each tile and its edges, a water polygon with an implicit outline and a building. */
async function panFeatures(url: string) {
  return [
    ...[0.25, 0.5].map((v, row) => ({
      type: 'Feature',
      properties: {layerName: 'road', owner: url, row},
      geometry: {type: 'LineString', coordinates: [[-0.1, v], [1.1, v + 0.2]]}
    })),
    {
      type: 'Feature',
      properties: {layerName: 'road', owner: url, row: 2},
      geometry: {type: 'LineString', coordinates: [[0, 0], [1, 1]]}
    },
    {
      type: 'Feature',
      properties: {layerName: 'water', owner: url, row: 3},
      geometry: {type: 'Polygon', coordinates: [[[0.6, 0.6], [0.95, 0.6], [0.95, 0.95], [0.6, 0.95], [0.6, 0.6]]]}
    },
    {
      type: 'Feature',
      properties: {layerName: 'building', owner: url, row: 4},
      geometry: {type: 'Polygon', coordinates: [[[0.1, 0.6], [0.3, 0.6], [0.3, 0.8], [0.1, 0.8], [0.1, 0.6]]]}
    }
  ];
}

/** The style of the pan tests. The layers in `hidden` have `visibility: none`. */
function panStyle(hidden: string[] = []) {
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

function panLayer(style = panStyle()) {
  return new BasemapLayer({id: 'basemap', mode: 'map', pickable: true, fetch: panFeatures, style});
}

/** A deck of 512 by 256 pixels at zoom 4: it shows two tiles across. */
async function openDeck(longitude: number, pitch = 0) {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 512, height: 256, minLayers: 2});
  const layer = panLayer();
  deck = new Deck({
    parent, width: 512, height: 256, useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    views: new MapView({id: 'map', repeat: false}),
    viewState: {longitude, latitude: 0, zoom: 4, pitch},
    layers: [layer], ...wait.deckProps, onError: error => wait.fail(error)
  });
  const close = () => {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  };
  return {deck, layer, wait, close};
}

/**
 * The owner, row and style of each feature that a pick of the whole canvas finds, sorted. One
 * rectangle pick reads the picking buffer a few times. A pick for each point is slow on a
 * loaded CI runner.
 */
async function picks(deck: Deck<MapView>) {
  const hits = await deck.pickObjectsAsync({x: 0, y: 0, width: 512, height: 256});
  return hits.map(hit => [hit.object?.properties?.owner, hit.object?.properties?.row,
    (hit as {basemapFeature?: {styleLayerId?: string}}).basemapFeature?.styleLayerId].join(' ')).sort();
}

/** The tile that owns each row of the shared street paths. */
function rowOwners(deck: Deck<MapView>) {
  const layers: Layer[] = (deck as unknown as {layerManager: {getLayers: () => Layer[]}}).layerManager.getLayers();
  // A batch with one drawing layer is not in the tree: its drawing layer is, with the batch as parent.
  const batch = layers
    .flatMap(layer => [layer, layer.parent as Layer | null])
    .find(layer => layer?.id.endsWith('-map-path-4-"street"'));
  expect(batch).toBeDefined();
  return (batch?.props.data as unknown[] | undefined)?.map((_, i) =>
    (getPathOwner(batch!, i)?.layer.props as {tile?: {id: string}} | undefined)?.tile?.id ?? null);
}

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

test('a pan that adds and removes tiles draws and picks as a new deck at the same view', async () => {
  const panned = await openDeck(0);
  try {
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    expect(countBatches(panned.layer)).toBeGreaterThan(0);
    // Tile 6 sorts before tile 7, which stays. Tile 8 goes out of view.
    panned.deck.setProps({viewState: {longitude: -20, latitude: 0, zoom: 4}});
    const image = await panned.wait.waitForStableFrame({frames: 4, timeout: 30_000});
    const pannedPicks = await picks(panned.deck);
    const fresh = await openDeck(-20);
    try {
      const expected = await fresh.wait.waitForStableFrame({frames: 4, timeout: 30_000});
      expect(countDifferences(image, expected)).toBe(0);
      const expectedPicks = await picks(fresh.deck);
      // The view shows parts of tiles 6 and 7 and 7 of their features.
      expect(expectedPicks.length).toBeGreaterThan(4);
      expect(pannedPicks).toEqual(expectedPicks);
      // The panned deck appends tile 6 after tile 7. A new deck packs tile 6 first.
      expect(rowOwners(panned.deck)).not.toEqual(rowOwners(fresh.deck));
    } finally {
      fresh.close();
    }
  } finally {
    panned.close();
  }
}, 120_000);

test('a tilted view draws and picks as a new deck after its layers are hidden and restored', async () => {
  const panned = await openDeck(20, 40);
  try {
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    // The pan keeps old rows in place and appends tile 7 after tile 8.
    panned.deck.setProps({viewState: {longitude: 0, latitude: 0, zoom: 4, pitch: 40}});
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    // Skip the building draws for some frames without a layer update, as the TV image test does.
    panned.deck.setProps({layerFilter: ({layer}) => !layer.id.includes('building')});
    await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    panned.deck.setProps({layerFilter: null});
    // Hide the streets and the buildings in the style, then show them again.
    for (const hidden of [['street', 'building-3d'], ['building-3d'], []]) {
      panned.deck.setProps({layers: [panLayer(panStyle(hidden))]});
      await panned.wait.waitForStableFrame({frames: 2, timeout: 30_000});
    }
    const image = await panned.wait.waitForStableFrame({frames: 4, timeout: 30_000});
    const pannedPicks = await picks(panned.deck);
    const fresh = await openDeck(0, 40);
    try {
      const expected = await fresh.wait.waitForStableFrame({frames: 4, timeout: 30_000});
      expect(countDifferences(image, expected)).toBe(0);
      const expectedPicks = await picks(fresh.deck);
      expect(expectedPicks.length).toBeGreaterThan(8);
      // The restored streets and buildings draw again.
      const styles = new Set(expectedPicks.map(hit => hit.split(' ')[2]));
      expect([styles.has('street'), styles.has('building-3d')]).toEqual([true, true]);
      expect(pannedPicks).toEqual(expectedPicks);
    } finally {
      fresh.close();
    }
  } finally {
    panned.close();
  }
}, 120_000);

// After a partial data update, the unchanged rows keep the replaced batch as their parent. If that
// batch kept its old drawing layer, each pan would add one more generation of rows to the memory.
test('a replaced batch does not keep its old drawing layer', async () => {
  const {deck, wait, close} = await openDeck(0);
  try {
    await wait.waitForStableFrame({frames: 2, timeout: 30_000});
    deck.setProps({viewState: {longitude: -20, latitude: 0, zoom: 4}});
    await wait.waitForStableFrame({frames: 2, timeout: 30_000});
    const {layerManager} = deck as unknown as {layerManager: {getLayers: () => Layer[]}};
    const replaced = new Set<CompositeLayer>();
    for (const layer of layerManager.getLayers()) {
      const {data} = layer.props as {data?: unknown};
      if (layer.isComposite || !Array.isArray(data)) continue;
      for (const row of data as {__source?: {parent: CompositeLayer}}[]) {
        const parent = row.__source?.parent;
        if (parent && parent !== layer.parent) replaced.add(parent);
      }
    }
    expect(replaced.size).toBeGreaterThan(0);
    expect([...replaced].flatMap(parent => parent.getSubLayers()).map(layer => layer.id)).toEqual([]);
  } finally {
    close();
  }
}, 120_000);

// `clipByInstance` replaces the cut of `ClipExtension` for each pixel with one test for each vertex.
test('lines and the outlines of fills draw with clipByInstance', async () => {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: Deck<MapView> | undefined;
  const wait = createStableFrameWait({getDeck: () => deck ?? null, width: 256, minLayers: 2, background: '#ffffff'});
  const layer = new BasemapLayer({
    id: 'basemap',
    mode: 'map',
    getStyleLayerProps: () => ({clipByInstance: true}),
    fetch: async () => [
      {
        type: 'Feature',
        properties: {layerName: 'area'},
        geometry: {type: 'Polygon', coordinates: [[[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]]]}
      },
      ...[0.05, 0.95].map(y => ({
        type: 'Feature',
        properties: {layerName: 'road'},
        geometry: {type: 'LineString', coordinates: [[0.01, y], [0.99, y]]}
      }))
    ],
    style: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [
        {id: 'area', type: 'fill', source: 'tiles', 'source-layer': 'area',
          paint: {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#ff0000'}},
        {id: 'road', type: 'line', source: 'tiles', 'source-layer': 'road',
          paint: {'line-color': '#0000ff', 'line-width': 4}}
      ]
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
    const {data} = await wait.waitForStableFrame({frames: 4, timeout: 30_000});
    let red = 0;
    let blue = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b] = data.slice(i, i + 3);
      if (r - Math.max(g, b) > 100) red++;
      if (b - Math.max(r, g) > 100) blue++;
    }
    // Each of the four tiles shows a corner of its square: two edges of 77 pixels.
    expect(red).toBeGreaterThan(560);
    expect(red).toBeLessThan(680);
    // Each tile also shows 123 pixels of a line, 4 pixels wide. Its soft edges can add a row.
    expect(blue).toBeGreaterThan(1900);
    expect(blue).toBeLessThan(2600);
  } finally {
    wait.cancel();
    deck?.finalize();
    parent.remove();
  }
}, 60_000);
