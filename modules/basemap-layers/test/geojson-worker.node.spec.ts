// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The GeoJSON source adapter, exercised in Node using a fake resource transport. Chromium tests
 * separately exercise the actual math.gl transport and packaged worker.
 */

import {afterEach, describe, expect, test, vi} from 'vitest';
import {createGeoJsonResourceState} from '../src/geojson-resource';
import {GeoJsonTask} from '../src/geojson-task';
import type {GeoJsonWorkerRequest} from '../src/geojson-worker';

/** Polygons with a hole, enough of them to go to the worker in several batches. */
function makePolygons(count: number) {
  const features = [];
  for (let i = 0; i < count; i++) {
    const lng = -60 + (i % 100) * 1.2;
    const lat = -40 + Math.floor(i / 100) * 1.2;
    const ring = (r: number, clockwise: boolean) => {
      const points = Array.from({length: 48}, (_, v) => {
        const angle = ((clockwise ? -v : v) / 48) * 2 * Math.PI;
        return [lng + r * Math.cos(angle), lat + r * Math.sin(angle)];
      });
      return [...points, points[0]];
    };
    features.push({
      type: 'Feature',
      id: i,
      properties: {i},
      geometry: {type: 'Polygon', coordinates: [ring(0.5, false), ring(0.2, true)]}
    });
  }
  return {type: 'FeatureCollection', features};
}

/** 3,000 polygons of 98 points: about 290,000 positions, three batches. */
const DATA = makePolygons(3000);

const MIXED = {
  type: 'FeatureCollection',
  features: [
    {type: 'Feature', properties: {name: 'A'}, geometry: {type: 'Point', coordinates: [1, 2]}},
    {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [-90, 0],
            [90, 0]
          ],
          [
            [0, -60],
            [0, 60]
          ]
        ]
      }
    }
  ]
};

const TILES = [
  {x: 0, y: 0, z: 0},
  {x: 1, y: 1, z: 1},
  {x: 7, y: 9, z: 4}
];

type Fake = {
  url: string;
  options: unknown;
  messages: GeoJsonWorkerRequest[];
};

/**
 * Loads `geojson-source.ts` afresh with a fake worker resource; 'fail' simulates a load failure
 * followed by a teardown rejection.
 */
async function loadWithFakeWorker(mode: 'run' | 'fail') {
  vi.resetModules();
  const fakes: Fake[] = [];
  class FakeWorker {
    onmessage: ((event: {data: unknown}) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onmessageerror: (() => void) | null = null;
    fake: Fake;
    state = createGeoJsonResourceState();
    constructor(url: URL, options: unknown) {
      this.fake = {url: String(url), options, messages: []};
      fakes.push(this.fake);
      if (mode === 'fail') {
        setTimeout(() => this.onerror?.(new Event('error')));
      }
    }
    postMessage(message: {type: string; payload: {input: {operation: string; input?: GeoJsonWorkerRequest}}}) {
      const sent = message.payload.input;
      if (sent.operation === 'run' && sent.input) this.fake.messages.push(sent.input);
      const request = structuredClone(sent);
      setTimeout(() => {
        let value;
        try {
          value = request.operation === 'run' && request.input
            ? GeoJsonTask.process(request.input, {}, {state: this.state} as any)
            : undefined;
        } catch (error) {
          value = {error: error instanceof Error ? error.message : String(error)};
        }
        this.onmessage?.({data: {source: 'loaders.gl', type: 'done', payload: {result: {value}}}});
      });
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', FakeWorker);
  // Exercise our source adapter in Node; real math.gl transport is covered in Chromium.
  vi.doMock('@math.gl/tasks', () => ({
    TaskRunner: class {
      private worker?: FakeWorker;
      async initializeTask(task: {worker: {create: () => FakeWorker}}) {
        const worker = this.worker = task.worker.create();
        const run = (input: GeoJsonWorkerRequest) => new Promise((resolve, reject) => {
          worker.onmessage = ({data}: any) => resolve(data.payload.result.value);
          worker.onerror = () => reject(new Error('worker failed'));
          worker.postMessage({type: 'process', payload: {input: {operation: 'run', input}}});
        });
        return {runTask: run};
      }
      async terminate() {
        this.worker?.terminate();
        if (mode === 'fail') throw new Error('Worker teardown failed');
      }
    }
  }));
  const module = await import('../src/geojson-source');
  return {module, fakes};
}

/** The tiles of a new source over `data`, cut on the main thread. */
async function getMainThreadTiles(data: unknown) {
  vi.resetModules();
  const {getGeoJsonTileFeatures} = await import('../src/geojson-source');
  const source = {type: 'geojson', data};
  return Promise.all(TILES.map(index => getGeoJsonTileFeatures(source, index)));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.doUnmock('@math.gl/tasks');
});

describe('GeoJSON worker', () => {
  test('tiles cut in the worker equal tiles cut on the main thread', async () => {
    const expected = await getMainThreadTiles(DATA);
    const {module, fakes} = await loadWithFakeWorker('run');
    const source = {type: 'geojson', data: DATA};
    const tiles = await Promise.all(
      TILES.map(index => module.getGeoJsonTileFeatures(source, index))
    );
    expect(tiles.map(features => features.length)).toEqual(expected.map(f => f.length));
    expect(tiles[2].length).toBeGreaterThan(0);
    expect(tiles).toEqual(expected);

    // One worker, started as a module next to the source's module, got the data in batches.
    expect(fakes).toHaveLength(1);
    expect(fakes[0].url).toMatch(/\/geojson-task-worker\.js$/);
    expect(fakes[0].options).toEqual({type: 'module'});
    const types = fakes[0].messages.map(message => message.type);
    expect(types.filter(type => type === 'features').length).toBe(3);
    expect(types.indexOf('index')).toBe(3);
    expect(types.slice(4)).toEqual(['tile', 'tile', 'tile']);
  });

  test('points go to the worker in batches of 10,000, without those that a filter rejects', async () => {
    const features = Array.from({length: 25_000}, (_, i) => ({
      type: 'Feature',
      properties: {i},
      geometry: {type: 'Point', coordinates: [i / 1000, 0]}
    }));
    const {module, fakes} = await loadWithFakeWorker('run');
    const getBatches = async (properties: Record<string, unknown>) => {
      const count = fakes[0]?.messages.length ?? 0;
      const source = {type: 'geojson', data: {type: 'FeatureCollection', features}, ...properties};
      await module.getGeoJsonTileFeatures(source, TILES[1]);
      return fakes[0].messages
        .slice(count)
        .flatMap(message => (message.type === 'features' ? [message.features.length] : []));
    };
    expect(await getBatches({})).toEqual([10_000, 10_000, 5000]);
    expect(await getBatches({filter: ['<', ['get', 'i'], 15_000]})).toEqual([10_000, 5000]);
  });

  test('every geometry type and the source options cross to the worker', async () => {
    const collection = {
      type: 'FeatureCollection',
      features: [{
        type: 'Feature',
        properties: {name: 'nested'},
        geometry: {type: 'GeometryCollection', geometries: MIXED.features.map(feature => feature.geometry)}
      }]
    };
    const sources = [
      {type: 'geojson', data: MIXED, buffer: 0},
      {type: 'geojson', data: MIXED, promoteId: 'name'},
      {type: 'geojson', data: MIXED.features[0], generateId: true},
      {type: 'geojson', data: makePolygons(50), cluster: false, tolerance: 3},
      {type: 'geojson', data: collection}
    ];
    vi.resetModules();
    const mainThread = await import('../src/geojson-source');
    const expected = await Promise.all(
      sources.map(source => mainThread.getGeoJsonTileFeatures({...source}, TILES[1]))
    );
    const {module} = await loadWithFakeWorker('run');
    const tiles = await Promise.all(
      sources.map(source => module.getGeoJsonTileFeatures({...source}, TILES[1]))
    );
    expect(tiles).toEqual(expected);
    expect(tiles[1].some((f: any) => f.id === 'A')).toBe(true);
    expect(tiles[0].some((f: any) => f.geometry.type === 'MultiLineString')).toBe(true);
  });

  test('a clustered source clusters in the worker', async () => {
    const points = Array.from({length: 10}, (_, i) => ({
      type: 'Feature',
      properties: {i},
      geometry: {type: 'Point', coordinates: [i * 0.001, 0]}
    }));
    const {module} = await loadWithFakeWorker('run');
    const features = (await module.getGeoJsonTileFeatures(
      {type: 'geojson', data: {type: 'FeatureCollection', features: points}, cluster: true},
      {x: 0, y: 0, z: 0}
    )) as any[];
    expect(features).toHaveLength(1);
    expect(features[0].properties).toMatchObject({cluster: true, point_count: 10});
  });

  /** 200 points in 40 places. One has no size, and one has no properties. */
  const POINTS = {
    type: 'FeatureCollection',
    features: Array.from({length: 200}, (_, i): object => ({
      type: 'Feature',
      properties: i === 7 ? null : {name: `n${i}`, open: i % 3 === 0, ...(i !== 3 && {size: i})},
      geometry: {type: 'Point', coordinates: [(i % 40) * 4 - 80, (i % 7) * 0.01]}
    }))
  };
  // A line of 100,000 positions ends the first batch of features in the middle of the points.
  POINTS.features.splice(100, 0, {
    type: 'Feature',
    properties: {name: 'line'},
    geometry: {type: 'LineString', coordinates: Array.from({length: 100_000}, (_, i) => [i / 1e6, 0])}
  });

  /** The tiles of a source over `POINTS`, on the main thread and with the fake worker. */
  async function getTilesOfPoints(properties: Record<string, unknown>) {
    // An expression that fails warns.
    vi.spyOn(console, 'warn').mockReturnValue(undefined);
    const source = {type: 'geojson', data: POINTS, ...properties};
    vi.resetModules();
    const mainThread = await import('../src/geojson-source');
    const expected = await Promise.all(
      TILES.map(index => mainThread.getGeoJsonTileFeatures({...source}, index))
    );
    const {module, fakes} = await loadWithFakeWorker('run');
    const workerSource = {...source};
    const tiles = await Promise.all(
      TILES.map(index => module.getGeoJsonTileFeatures(workerSource, index))
    );
    return {expected, tiles, messages: fakes.flatMap(fake => fake.messages)};
  }

  test('the features that the filter rejects are not sent to the worker', async () => {
    const {expected, tiles, messages} = await getTilesOfPoints({
      filter: ['get', 'open'],
      generateId: true
    });
    expect(tiles[0].length).toBeGreaterThan(0);
    expect(tiles[0].every((feature: any) => feature.properties.open)).toBe(true);
    expect(tiles).toEqual(expected);
    const [features] = messages;
    expect(features.type === 'features' && features.features).toHaveLength(67);
  });

  test('clusters have the same properties in the worker, which reduces them with operators', async () => {
    const {expected, tiles, messages} = await getTilesOfPoints({
      cluster: true,
      clusterMaxZoom: 6,
      clusterProperties: {
        sum: ['+', ['number', ['get', 'size'], 0]],
        // A point without a size makes the value null.
        sizes: ['+', ['get', 'size']],
        largest: ['max', ['number', ['get', 'size'], 0]],
        open: ['any', ['boolean', ['get', 'open'], false]],
        names: [['concat', ['accumulated'], ['get', 'names']], ['get', 'name']]
      }
    });
    const clusters = tiles.flat().filter((feature: any) => feature.properties.cluster) as any[];
    expect(clusters.length).toBeGreaterThan(4);
    expect(clusters.some(cluster => cluster.properties.sizes === null)).toBe(true);
    expect(clusters.some(cluster => cluster.properties.sizes > 0)).toBe(true);
    expect(tiles).toEqual(expected);
    // The expressions stay on the main thread.
    expect(messages.slice(0, 3).map(({type}) => type)).toEqual(['features', 'features', 'index']);
    expect(messages[2]).toMatchObject({
      clusterOperators: {sum: '+', sizes: '+', largest: 'max', open: 'any', names: 'concat'}
    });
  });

  test('clusters keep their properties where points past the edge of Web Mercator tiles are dropped', async () => {
    // Every third place is past the edge. The two positions of the last feature are not.
    const features: object[] = Array.from({length: 30}, (_, i) => ({
      type: 'Feature',
      properties: {size: 2 ** i},
      geometry: {type: 'Point', coordinates: [i / 100, i % 3 === 0 ? -87 : 0]}
    }));
    features.push({
      type: 'Feature',
      properties: {size: 0.5},
      geometry: {
        type: 'MultiPoint',
        coordinates: [
          [0, 0],
          [0, 89],
          [0.1, 0]
        ]
      }
    });
    const {module, fakes} = await loadWithFakeWorker('run');
    const {log} = await import('@deck.gl/core');
    vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const source = {
      type: 'geojson',
      data: {type: 'FeatureCollection', features},
      cluster: true,
      clusterProperties: {sum: ['+', ['get', 'size']]}
    };
    const options = {clipToMercatorRange: true};
    const tile = (await module.getGeoJsonTileFeatures(source, TILES[0], options)) as any[];
    // The sum of 2 ** i for each point that is left, and two times 0.5.
    const sum = features.slice(0, 30).reduce((total, _, i) => total + (i % 3 ? 2 ** i : 0), 1);
    expect(tile).toHaveLength(1);
    expect(tile[0].properties).toMatchObject({point_count: 22, sum});
    module.setGeoJsonWorkerEnabled(false);
    expect(await module.getGeoJsonTileFeatures({...source}, TILES[0], options)).toEqual(tile);
    expect(fakes[0].messages.map(({type}) => type)).toEqual(['features', 'index', 'tile']);
  });

  test('a source with another reduce expression is indexed on the main thread', async () => {
    const {expected, tiles, messages} = await getTilesOfPoints({
      cluster: true,
      clusterProperties: {
        names: [['concat', ['accumulated'], ' ', ['get', 'names']], ['get', 'name']]
      }
    });
    expect(tiles).toEqual(expected);
    expect((tiles[0] as any[])[0].properties.names).toMatch(/^n0 n\d+ /);
    expect(messages).toEqual([]);
  });

  test('a source cut at the edges of Web Mercator tiles in the worker warns once, as on the main thread', async () => {
    const data = {type: 'FeatureCollection', features: [
      {type: 'Feature', properties: {name: 'inside'}, geometry: {type: 'Point', coordinates: [0, -83]}},
      {type: 'Feature', properties: {name: 'past'}, geometry: {type: 'Point', coordinates: [90, -89.5]}}
    ]};
    const {module} = await loadWithFakeWorker('run');
    const {log} = await import('@deck.gl/core');
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const source = {type: 'geojson', data};
    const clip = {clipToMercatorRange: true};
    const [clipped] = await Promise.all(TILES.map(index => module.getGeoJsonTileFeatures(source, index, clip)));
    const unclipped = await module.getGeoJsonTileFeatures(source, TILES[0]);
    expect(clipped.map((f: any) => f.properties.name)).toEqual(['inside']);
    expect(unclipped.map((f: any) => f.properties.name)).toContain('past');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  test('invalid data rejects each tile request, as on the main thread', async () => {
    // geojson-vt accepts most malformed GeoJSON, but not a feature that is `null`.
    const source = {type: 'geojson', data: {type: 'FeatureCollection', features: [null]}};
    vi.resetModules();
    const mainThread = await import('../src/geojson-source');
    await expect(mainThread.getGeoJsonTileFeatures(source, TILES[0])).rejects.toThrow();
    const {module} = await loadWithFakeWorker('run');
    await expect(module.getGeoJsonTileFeatures(source, TILES[0])).rejects.toThrow();
    await expect(module.getGeoJsonTileFeatures(source, TILES[1])).rejects.toThrow();
  });

  test('a worker that fails to load falls back even when teardown rejects', async () => {
    const expected = await getMainThreadTiles(DATA);
    const {module, fakes} = await loadWithFakeWorker('fail');
    const source = {type: 'geojson', data: DATA};
    const tiles = await Promise.all(
      TILES.map(index => module.getGeoJsonTileFeatures(source, index))
    );
    expect(tiles).toEqual(expected);
    // Later sources do not try the failed worker again.
    const later = await module.getGeoJsonTileFeatures({type: 'geojson', data: DATA}, TILES[0]);
    expect(later).toEqual(expected[0]);
    expect(fakes).toHaveLength(1);
  });

  test('without a Worker global, tiles are cut on the main thread', async () => {
    vi.resetModules();
    expect(typeof (globalThis as any).Worker).toBe('undefined');
    const {getGeoJsonTileFeatures} = await import('../src/geojson-source');
    const features = await getGeoJsonTileFeatures({type: 'geojson', data: MIXED}, TILES[0]);
    expect(features.length).toBeGreaterThan(0);
  });
});
