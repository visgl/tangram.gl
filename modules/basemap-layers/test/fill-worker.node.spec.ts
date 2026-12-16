// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The workers that triangulate the fills of vector tiles, exercised in Node with a fake task
 * transport. The task itself runs as it runs in the worker.
 */

import {afterEach, describe, expect, test, vi} from 'vitest';
import type {FillPolygons} from '../src/fill-triangles';

/** A feature of the source layer `layerName` with a square polygon. */
function squareFeature(layerName: string, x: number) {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [x, 0],
          [x + 0.1, 0],
          [x + 0.1, 0.1],
          [x, 0.1],
          [x, 0]
        ]
      ]
    },
    properties: {layerName}
  };
}

/** The polygon rows of `GeoJsonLayer` for `features`. */
function getRows(features: any[]) {
  return features.map((feature, index) => ({
    geometry: feature.geometry,
    __source: {object: feature, index}
  }));
}

const UTM =
  '+proj=tmerc +lat_0=0 +lon_0=9 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs';
const UTM_PROJECTION = {crs: UTM, unitsPerWorldUnit: [1e-5, 1e-5, 1e-5]};

type FakeWorker = {url: string; options: unknown; inputs: FillPolygons[]};

/**
 * Loads the fill worker client afresh, with workers that run their task, or fail: all of them, or
 * those whose URL matches `failing`.
 */
async function loadWithFakeWorker(
  mode: 'run' | 'fail' | 'fail-start',
  cores = 4,
  failing?: RegExp,
  waitForResult?: () => Promise<void>
) {
  vi.resetModules();
  const workers: FakeWorker[] = [];
  vi.stubGlobal('navigator', {hardwareConcurrency: cores});
  vi.stubGlobal(
    'Worker',
    class {
      constructor(url: URL, options: unknown) {
        workers.push({url: String(url), options, inputs: []});
      }
    }
  );
  let terminated = 0;
  vi.doMock('@math.gl/tasks', () => ({
    TaskRunner: class {
      async initializeTask(task: {
        worker: {create: () => unknown};
        process?: (input: FillPolygons) => unknown;
      }) {
        task.worker.create();
        if (mode === 'fail-start') throw new Error('worker initialization failed');
        const worker = workers[workers.length - 1];
        return {
          runTask: async (input: FillPolygons, controls: unknown) => {
            expect(controls).toEqual({inputOwnership: 'transfer', outputOwnership: 'transfer'});
            if (mode === 'fail' || failing?.test(worker.url)) throw new Error('worker failed');
            worker.inputs.push(input);
            await waitForResult?.();
            const process = task.process ?? (await import('../src/projected-fill-task')).ProjectedFillTask.process;
            return process(structuredClone(input));
          }
        };
      }
      async terminate() {
        terminated++;
      }
    }
  }));
  const client = await import('../src/fill-worker');
  const triangles = await import('../src/fill-triangles');
  const layers = await import('../src/globe-layers');
  return {client, triangles, layers, workers, getTerminated: () => terminated};
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('@math.gl/tasks');
});

describe('triangulateTileFills', () => {
  test('triangulates the polygons of fill source layers in module workers', async () => {
    const {client, triangles, workers} = await loadWithFakeWorker('run');
    const wood = squareFeature('wood', 0);
    const road = squareFeature('road', 0.5);
    await client.triangulateTileFills([wood, road], new Set(['wood']));
    expect(workers).toHaveLength(2);
    for (const worker of workers) {
      expect(worker.url).toMatch(/\/fill-task-worker\.js$/);
      expect(worker.options).toEqual({type: 'module'});
    }
    expect(workers.flatMap(worker => worker.inputs).map(input => input.polygonStarts.length)).toEqual([2]);
    const data = triangles.getFillPolygonData(getRows([wood]));
    expect(data?.attributes.indices).toHaveLength(6);
    expect(triangles.getFillPolygonData(getRows([road]))).toBeNull();
  });

  test('starts a worker for each core past two, from two to four', async () => {
    for (const [cores, count] of [
      [1, 2],
      [4, 2],
      [5, 3],
      [10, 4],
      [0, 2]
    ]) {
      const {client, workers} = await loadWithFakeWorker('run', cores);
      await client.triangulateTileFills([squareFeature('wood', 0)], null);
      expect(workers).toHaveLength(count);
    }
  });

  test('starts the projected workers for the first tile of a projected view only', async () => {
    const {client, triangles, workers} = await loadWithFakeWorker('run');
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(workers.map(worker => worker.url.split('/').pop())).toEqual([
      'fill-task-worker.js',
      'fill-task-worker.js'
    ]);
    const lngLatWood = squareFeature('wood', 10);
    await client.triangulateTileFills([lngLatWood], null, UTM_PROJECTION);
    expect(workers.map(worker => worker.url.split('/').pop())).toEqual([
      'fill-task-worker.js',
      'fill-task-worker.js',
      'projected-fill-task-worker.js',
      'projected-fill-task-worker.js'
    ]);
    expect(workers[2].options).toEqual({type: 'module'});
    expect(workers[2].inputs.map(input => input.projection)).toEqual([UTM_PROJECTION]);
    expect(triangles.getFillPolygonData(getRows([wood]))).not.toBeNull();
    expect(triangles.getFillPolygonData(getRows([lngLatWood]), UTM)).not.toBeNull();
  });

  test('converts the paths of a projected tile in the projected workers', async () => {
    const {client, workers} = await loadWithFakeWorker('run');
    const paths = await import('../src/path-positions');
    const wood = squareFeature('wood', 10);
    const road = {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [10, 60],
          [10.1, 60.1]
        ]
      },
      properties: {layerName: 'road'}
    };
    await client.triangulateTileFills([wood, road], new Set(['wood']), UTM_PROJECTION, new Set(['road', 'wood']));
    const [input] = workers.flatMap(worker => worker.inputs) as any[];
    expect(input.paths.pathStarts).toEqual(new Uint32Array([0, 5, 7]));
    const lineRows = getRows([road]);
    const data = paths.getPathPositionData(lineRows, UTM);
    expect(data?.attributes.getPath.value).toHaveLength(6);
    // Projected positions, in metres.
    expect(data!.attributes.getPath.value[0]).toBeGreaterThan(1000);
    const ringRows = getRows([{geometry: {coordinates: wood.geometry.coordinates[0]}}]);
    expect(paths.getPathPositionData(ringRows, UTM)).not.toBeNull();
  });

  test('converts no paths for a map view, or without path source layers', async () => {
    const {client, workers} = await loadWithFakeWorker('run');
    const paths = await import('../src/path-positions');
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null, null, null);
    const lngLatWood = squareFeature('wood', 10);
    await client.triangulateTileFills([lngLatWood], null, UTM_PROJECTION);
    expect(workers.flatMap(worker => worker.inputs).map((input: any) => input.paths)).toEqual([
      undefined,
      undefined
    ]);
    const ringRows = getRows([{geometry: {coordinates: lngLatWood.geometry.coordinates[0]}}]);
    expect(paths.getPathPositionData(ringRows, UTM)).toBeNull();
  });

  test('leaves projected fills to the main thread when the projected workers fail', async () => {
    const {client, triangles, getTerminated} = await loadWithFakeWorker(
      'run',
      4,
      /projected-fill-task-worker/
    );
    const lngLatWood = squareFeature('wood', 10);
    await client.triangulateTileFills([lngLatWood], null, UTM_PROJECTION);
    expect(getTerminated()).toBe(1);
    expect(triangles.getFillPolygonData(getRows([lngLatWood]), UTM)).toBeNull();
    // The map workers still triangulate the tiles of a map view.
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(triangles.getFillPolygonData(getRows([wood]))).not.toBeNull();
    expect(getTerminated()).toBe(1);
  });

  test('spreads tiles over the workers', async () => {
    const {client, workers} = await loadWithFakeWorker('run');
    await Promise.all([
      client.triangulateTileFills([squareFeature('wood', 0)], null),
      client.triangulateTileFills([squareFeature('wood', 0.2)], null)
    ]);
    expect(workers.map(worker => worker.inputs.length)).toEqual([1, 1]);
  });

  test('gives a free worker to the waiting tile of the lowest priority, read when it frees', async () => {
    let release!: () => void;
    const result = new Promise<void>(resolve => {
      release = resolve;
    });
    // The left edge of each tile's square, in the order the workers start the tiles.
    const started: number[] = [];
    const seen = new Set<FillPolygons>();
    const {client, workers} = await loadWithFakeWorker('run', 4, undefined, () => {
      for (const input of workers.flatMap(worker => worker.inputs)) {
        if (!seen.has(input)) {
          seen.add(input);
          const xs = input.positions.filter((_, i) => i % 2 === 0);
          started.push(Math.round(Math.min(...xs) * 10) / 10);
        }
      }
      return result;
    });
    const busy = [0, 0.1].map(x => client.triangulateTileFills([squareFeature('wood', x)], null));
    // Two workers are busy. Four tiles wait, with these priorities; two have the same priority.
    const priorities = [3, 1, 2, 1];
    const waiting = priorities.map((_, i) =>
      client.triangulateTileFills(
        [squareFeature('wood', 0.2 + i / 10)],
        null,
        null,
        undefined,
        undefined,
        () => priorities[i]
      )
    );
    await vi.waitFor(() => expect(started).toHaveLength(2));
    // The view moves before a worker frees: the first tile is now the nearest.
    priorities[0] = 0.5;
    release();
    await Promise.all([...busy, ...waiting]);
    expect(started).toEqual([0, 0.1, 0.2, 0.3, 0.5, 0.4]);
  });

  test('settles all tiles when several worker initializers reject', async () => {
    const {client, triangles, workers, getTerminated} = await loadWithFakeWorker('fail-start');
    const features = Array.from({length: 5}, (_, i) => squareFeature('wood', i / 10));
    await Promise.all(features.map(feature => client.triangulateTileFills([feature], null)));
    await client.triangulateTileFills(features, null);
    expect(workers).toHaveLength(2);
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(0);
    expect(getTerminated()).toBe(1);
    expect(triangles.getFillPolygonData(getRows(features))).toBeNull();
  });

  test('leaves the fills to the main thread when the worker fails', async () => {
    const {client, triangles, getTerminated} = await loadWithFakeWorker('fail');
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(getTerminated()).toBe(1);
    expect(triangles.getFillPolygonData(getRows([wood]))).toBeNull();
    // Later tiles do not wait for a failed worker.
    await client.triangulateTileFills([squareFeature('wood', 0.3)], null);
    expect(getTerminated()).toBe(1);
  });

  test('leaves the fills to the main thread without workers', async () => {
    vi.resetModules();
    const client = await import('../src/fill-worker');
    const triangles = await import('../src/fill-triangles');
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(triangles.getFillPolygonData(getRows([wood]))).toBeNull();
  });

  test('can be turned off for tests', async () => {
    const {client, triangles, workers} = await loadWithFakeWorker('run');
    client.setFillWorkerEnabled(false);
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(workers).toHaveLength(0);
    expect(triangles.getFillPolygonData(getRows([wood]))).toBeNull();
  });
});

describe('getVectorTileLoader', () => {
  const source = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']} as any;

  test('triangulates the fills of a tile loaded in a map view', async () => {
    const {triangles, layers} = await loadWithFakeWorker('run');
    const features = [squareFeature('wood', 0)];
    const loader = {getTileData: async () => features} as any;
    const load = layers.getVectorTileLoader(source, loader, undefined, {
      target: () => ({projection: null}),
      sourceLayers: () => new Set(['wood'])
    });
    expect(await load({index: {x: 0, y: 0, z: 0}} as any)).toBe(features);
    expect(triangles.getFillPolygonData(getRows(features))).not.toBeNull();
  });

  test('triangulates the fills of a tile loaded in a projected view', async () => {
    const {triangles, layers, workers} = await loadWithFakeWorker('run');
    const {getTileFeaturesInLngLat} = await import('../src/projected-tile-data');
    const crs =
      '+proj=tmerc +lat_0=0 +lon_0=9 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs';
    const projection = {crs, unitsPerWorldUnit: [1e-5, 1e-5, 1e-5]};
    const features = [squareFeature('wood', 0)];
    const index = {x: 135, y: 72, z: 8};
    const loader = {getTileData: async () => features} as any;
    const load = layers.getVectorTileLoader(source, loader, undefined, {
      target: () => ({projection}),
      sourceLayers: () => new Set(['wood'])
    });
    expect(await load({index} as any)).toBe(features);
    expect(workers.flatMap(worker => worker.inputs).map(input => input.projection)).toEqual([
      projection
    ]);
    const rows = getRows(getTileFeaturesInLngLat(features, index));
    expect(triangles.getFillPolygonData(rows)).toBeNull();
    const data = triangles.getFillPolygonData(rows, crs);
    expect(data?.attributes.indices.length).toBeGreaterThan(0);
    // Projected positions, in metres.
    expect(Math.abs(data!.attributes.getPolygon.value[0])).toBeGreaterThan(1000);
  });

  test('converts the paths of a tile loaded in a projected view only', async () => {
    const {layers, workers} = await loadWithFakeWorker('run');
    const projection = {crs: UTM, unitsPerWorldUnit: [1e-5, 1e-5, 1e-5]};
    const features = [squareFeature('wood', 0)];
    const loader = {getTileData: async () => features} as any;
    const pathSourceLayers = vi.fn(() => new Set(['wood']));
    for (const target of [{projection: null}, {projection}]) {
      await layers.getVectorTileLoader(source, loader, undefined, {
        target: () => target,
        sourceLayers: () => new Set(['wood']),
        pathSourceLayers
      })({index: {x: 135, y: 72, z: 8}} as any);
    }
    expect(pathSourceLayers).toHaveBeenCalledTimes(1);
    const inputs = workers.flatMap(worker => worker.inputs) as any[];
    expect(inputs.map(input => Boolean(input.paths))).toEqual([false, true]);
  });

  test.each([null, UTM_PROJECTION])(
    'removes cancelled tiles from the queue and discards active results with projection %j',
    async projection => {
      let release!: () => void;
      const result = new Promise<void>(resolve => { release = resolve; });
      const waitForResult = vi.fn(() => result);
      const {layers, triangles, workers, getTerminated} = await loadWithFakeWorker(
        'run', 4, undefined, waitForResult
      );
      const {getTileFeaturesInLngLat} = await import('../src/projected-tile-data');
      const index = {x: 135, y: 72, z: 8};
      const features = Array.from({length: 4}, (_, i) => [squareFeature('wood', i / 10)]);
      const loadTile = (i: number, signal?: AbortSignal) => layers.getVectorTileLoader(
        source,
        {getTileData: async () => features[i]} as any,
        undefined,
        {target: () => ({projection}), sourceLayers: () => null}
      )({index, signal} as any);

      const active = new AbortController();
      const queued = new AbortController();
      const requests = [loadTile(0, active.signal), loadTile(1), loadTile(2, queued.signal), loadTile(3)];
      try {
        await vi.waitFor(() => expect(waitForResult).toHaveBeenCalledTimes(2));
        const cancelled = vi.fn();
        void Promise.all([requests[0], requests[2]]).then(cancelled);
        queued.abort();
        active.abort();
        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
        expect(waitForResult).toHaveBeenCalledTimes(2);
      } finally {
        release();
      }
      await Promise.all(requests);
      expect(workers.flatMap(worker => worker.inputs)).toHaveLength(3);
      expect(getTerminated()).toBe(0);
      const cached = features.map(tile => triangles.getFillPolygonData(
        getRows(projection ? getTileFeaturesInLngLat(tile, index) : tile),
        projection?.crs
      ));
      expect(cached.map(Boolean)).toEqual([false, true, false, true]);
    }
  );

  test('leaves a tile loaded in another view, or cancelled, to the main thread', async () => {
    const {triangles, layers, workers} = await loadWithFakeWorker('run');
    const features = [squareFeature('wood', 0)];
    const loader = {getTileData: async () => features} as any;
    const fills = {target: () => null, sourceLayers: () => null};
    await layers.getVectorTileLoader(source, loader, undefined, fills)({} as any);
    const signal = AbortSignal.abort();
    await layers.getVectorTileLoader(source, loader, undefined, {
      ...fills,
      target: () => ({projection: null})
    })({signal} as any);
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(0);
    expect(triangles.getFillPolygonData(getRows(features))).toBeNull();
  });
});

describe('getPathSourceLayers', () => {
  test('lists the source layers of the line and fill layers of a source', async () => {
    const {getPathSourceLayers} = await import('../src/globe-layers');
    const tiles = {type: 'vector'};
    const style = {version: 8, sources: {tiles}, layers: []} as any;
    const layer = (type: string, sourceLayer?: string) => ({
      id: `${type}-${sourceLayer}`,
      type,
      source: 'tiles',
      ...(sourceLayer ? {'source-layer': sourceLayer} : {})
    });
    const styleLayers = [
      layer('fill', 'water'),
      layer('line', 'road'),
      layer('fill-extrusion', 'building'),
      layer('symbol', 'place')
    ] as any[];
    expect(getPathSourceLayers(styleLayers, style, tiles as any)).toEqual(new Set(['water', 'road']));
    expect(getPathSourceLayers([...styleLayers, layer('line')] as any[], style, tiles as any)).toBeNull();
  });
});

describe('getFillSourceLayers', () => {
  test('lists the source layers of the fill layers of a source', async () => {
    const {getFillSourceLayers} = await import('../src/globe-layers');
    const tiles = {type: 'vector'};
    const other = {type: 'vector'};
    const style = {version: 8, sources: {tiles, other}, layers: []} as any;
    const layer = (type: string, sourceId: string, sourceLayer?: string) => ({
      id: `${type}-${sourceLayer}`,
      type,
      source: sourceId,
      ...(sourceLayer ? {'source-layer': sourceLayer} : {})
    });
    const styleLayers = [
      layer('fill', 'tiles', 'water'),
      layer('fill', 'tiles', 'landcover'),
      layer('fill-extrusion', 'tiles', 'building'),
      layer('line', 'tiles', 'road'),
      layer('fill', 'other', 'park')
    ] as any[];
    expect(getFillSourceLayers(styleLayers, style, tiles as any)).toEqual(
      new Set(['water', 'landcover'])
    );
    expect(
      getFillSourceLayers([...styleLayers, layer('fill', 'tiles')] as any[], style, tiles as any)
    ).toBeNull();
  });
});
