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
            // As `clonePayload` of math.gl: an input that cannot be cloned throws before it is sent.
            structuredClone(input);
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

  test('starts no worker for a cancelled tile or a content that is not features', async () => {
    const {client, workers} = await loadWithFakeWorker('run');
    const cancelled = new AbortController();
    cancelled.abort();
    await client.triangulateTileFills([squareFeature('wood', 0)], null, null, undefined, cancelled.signal);
    await client.triangulateTileFills({features: []}, null);
    expect(workers).toHaveLength(0);
  });

  test('keeps the pool when the input of one tile cannot be made', async () => {
    const {client, getTerminated} = await loadWithFakeWorker('run');
    const pool = client.getTileTaskPool()!;
    const result = await pool.run(() => {
      throw new Error('no input');
    });
    expect(result).toBeNull();
    expect(getTerminated()).toBe(0);
    expect(client.getTileTaskPool()).not.toBeNull();
  });

  test('stops a failed pool when its workers do not terminate', async () => {
    vi.resetModules();
    vi.stubGlobal('navigator', {hardwareConcurrency: 4});
    vi.stubGlobal('Worker', class {});
    // Not a `vi.fn`: a spy handles the rejections of the promises that it returns.
    let terminated = 0;
    vi.doMock('@math.gl/tasks', () => ({
      TaskRunner: class {
        async terminate() {
          terminated++;
          throw new Error('terminate failed');
        }
        async initializeTask() {
          return {
            runTask: async () => {
              throw new Error('worker failed');
            }
          };
        }
      }
    }));
    const client = await import('../src/fill-worker');
    const triangles = await import('../src/fill-triangles');
    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const wood = squareFeature('wood', 0);
      await client.triangulateTileFills([wood], null);
      await client.triangulateTileFills([squareFeature('wood', 0.3)], null);
      await new Promise(resolve => setTimeout(resolve, 0));
      // The failed pool is not used again, and the rejection of `terminate` is handled.
      expect(terminated).toBe(1);
      expect(unhandled).toEqual([]);
      expect(triangles.getFillPolygonData(getRows([wood]))).toBeNull();
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  test('leaves the fills and the tiles to the main thread where no task runner can start', async () => {
    vi.resetModules();
    vi.stubGlobal('Worker', class {});
    vi.doMock('@math.gl/tasks', () => ({
      TaskRunner: class {
        constructor() {
          throw new Error('no worker URL');
        }
      }
    }));
    const client = await import('../src/fill-worker');
    const triangles = await import('../src/fill-triangles');
    const wood = squareFeature('wood', 0);
    await client.triangulateTileFills([wood], null);
    expect(triangles.getFillPolygonData(getRows([wood]))).toBeNull();
    expect(client.getTileTaskPool()).toBeNull();
  });
});

describe('getVectorTileLoader', () => {
  test('loads the tile with the source loader without fills or a tile task', async () => {
    vi.resetModules();
    const layers = await import('../src/globe-layers');
    const features = [squareFeature('wood', 0)];
    const loader = {getTileData: vi.fn(async () => features)};
    const tile = {index: {x: 0, y: 0, z: 0}};
    const source = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']} as any;
    expect(await layers.getVectorTileLoader(source, loader as any)(tile as any)).toBe(features);
    expect(loader.getTileData).toHaveBeenCalledWith(tile);
  });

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
    // Only a projected view draws extrusions from the worker's triangles.
    const sourceLayers = vi.fn((projected: boolean) => new Set(projected ? ['wood', 'building'] : ['wood']));
    for (const target of [{projection: null}, {projection}]) {
      await layers.getVectorTileLoader(source, loader, undefined, {
        target: () => target,
        sourceLayers,
        pathSourceLayers
      })({index: {x: 135, y: 72, z: 8}} as any);
    }
    expect(pathSourceLayers).toHaveBeenCalledTimes(1);
    expect(sourceLayers.mock.calls).toEqual([[false], [true]]);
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

describe('getVectorTileLoader with the tile worker', () => {
  const source = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']} as any;
  const index = {x: 0, y: 0, z: 0};
  const shapes = {id: 'shapes', type: 'fill', source: 'tiles', 'source-layer': 'shapes'} as any;
  const outline = {
    id: 'outline',
    type: 'line',
    source: 'tiles',
    'source-layer': 'shapes',
    filter: ['==', ['geometry-type'], 'Polygon']
  } as any;

  /** The bytes of a tile with one box, as `TileBytesLoader` keeps them, and a loader for them. */
  async function getTileLoaders(
    box: [number, number, number, number] = [-40, -20, 40, 20],
    appMvt: Record<string, unknown> = {}
  ) {
    const {encodeBoxTile} = await import('./fixtures/mvt-test-tile');
    const {TileBytesLoader} = await import('../src/tile-task-loader');
    const {MVTLoader} = await import('@loaders.gl/tiles/mvt');
    const encoded = encodeBoxTile(box);
    const getBytes = () => encoded.slice().buffer;
    const mvt = {
      ...MVTLoader.options.mvt,
      shape: 'geojson-table',
      coordinates: 'local',
      tileIndex: index,
      ...appMvt
    };
    const bytesLoader = {
      getTileData: vi.fn(async () => TileBytesLoader.parse(getBytes(), {mvt, core: {worker: false}}))
    };
    const {parse} = await import('@loaders.gl/core');
    const features = ((await parse(getBytes(), MVTLoader, {mvt, core: {worker: false}} as any)) as any)
      .features;
    const loader = {getTileData: vi.fn(async () => features)};
    return {bytesLoader, loader, features};
  }

  /** The loader options; on a globe (`'globe'`), the tile has no fill target. */
  function getOptions(bytesLoader: unknown, enabled = true, projection: unknown = null) {
    return [
      {target: () => (projection === 'globe' ? null : {projection}), sourceLayers: () => null} as any,
      {enabled: () => enabled, loader: bytesLoader, styleLayers: () => [shapes, outline]}
    ] as const;
  }

  test('decodes, filters and triangulates a tile of a map view in the tile worker', async () => {
    const {layers, triangles, workers} = await loadWithFakeWorker('run');
    const {TileFeatures} = await import('../src/tile-features');
    const {TileFilters} = await import('../src/tile-filter');
    const {bytesLoader, loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const content = await layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)(
      {index} as any
    );
    expect(content).toBeInstanceOf(TileFeatures);
    expect(loader.getTileData).not.toHaveBeenCalled();
    // With 4 cores: 2 workers, as for the fill triangles.
    expect(workers.map(worker => worker.url.split('/').pop())).toEqual(
      Array(2).fill('tile-task-worker.js')
    );
    expect(workers.map(worker => worker.options)).toEqual(Array(2).fill({type: 'module'}));
    const pass = new TileFilters().createTilePass(content);
    const drawn = pass.filter(shapes, 1);
    expect(drawn).toEqual(features);
    expect(pass.filter(outline, 1)[0]).toBe(drawn[0]);
    expect(triangles.getFillPolygonData(getRows(drawn))?.attributes.indices).toHaveLength(6);
  });

  test.each([
    ['below the last zoom of the source', 5, 3.7, [1, 2, 3, 4, 5, 6]],
    ['at the last zoom of the source', 0, 3.7, [1, 2, 3, 4]],
    ['of a source without a last zoom', undefined, 3.7, [1, 2, 3, 4]],
    ['at a low view zoom', 5, 0.5, [0, 1, 2, 3]],
    ['without a view', 5, undefined, [0, 1, 2]]
  ])('runs the filters at the zooms around the view for a tile %s', async (_, maxzoom, zoom, zooms) => {
    const {layers, workers} = await loadWithFakeWorker('run');
    const {bytesLoader, loader} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    await layers.getVectorTileLoader({...source, maxzoom}, loader as any, undefined, fills, {
      ...tileTask,
      zoom: () => zoom
    } as any)({index} as any);
    expect(workers.flatMap(worker => worker.inputs.map((input: any) => input.zooms))).toEqual([zooms]);
  });

  test('runs the filters of the next zooms in the worker when the view comes near them', async () => {
    const {layers, workers} = await loadWithFakeWorker('run');
    const {TileFilters} = await import('../src/tile-filter');
    const {bytesLoader, loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const detail = {...outline, id: 'detail', minzoom: 5, filter: ['any', outline.filter, false]};
    const content = await layers.getVectorTileLoader(source, loader as any, undefined, fills, {
      ...tileTask,
      styleLayers: () => [shapes, outline, detail],
      zoom: () => 3.7
    } as any)({index} as any);
    const getInputs = () => workers.flatMap(worker => worker.inputs as any[]);
    content.prepareForZoom(3.9);
    expect(getInputs()).toHaveLength(1);
    content.prepareForZoom(4);
    content.prepareForZoom(4.5);
    await vi.waitFor(() => expect((content as any).parts).toHaveLength(2));
    expect(getInputs()).toHaveLength(2);
    // Only the filter that the worker has not run.
    expect(getInputs()[1].zooms).toEqual([5, 6]);
    expect(getInputs()[1].groups).toHaveLength(1);
    const pass = new TileFilters().createTilePass(content);
    expect(pass.filter(detail as any, 5.5)).toEqual(features);
    expect(pass.filter(detail as any, 5.5)[0]).toBe(pass.filter(shapes, 5.5)[0]);
    expect((content as any).all).toBeNull();
  });

  test('does not run the filters of the next zooms after the main thread decoded the tile', async () => {
    const held: (() => void)[] = [];
    let hold = false;
    const {layers, workers} = await loadWithFakeWorker('run', 4, undefined, () =>
      hold ? new Promise<void>(resolve => held.push(resolve)) : Promise.resolve()
    );
    const {bytesLoader, loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const detail = {...outline, id: 'detail', minzoom: 5, filter: ['any', outline.filter, false]};
    const load = layers.getVectorTileLoader(source, loader as any, undefined, fills, {
      ...tileTask,
      styleLayers: () => [shapes, outline, detail],
      zoom: () => 3.7
    } as any);
    const getInputs = () => workers.flatMap(worker => worker.inputs as any[]);
    const content = await load({index} as any);
    // Two tiles keep both workers busy, so that the task for the next zooms waits.
    hold = true;
    const others = [load({index} as any), load({index} as any)];
    await vi.waitFor(() => expect(held).toHaveLength(2));
    content.prepareForZoom(4);
    expect(content.getAll()).toEqual(features);
    hold = false;
    held.forEach(release => release());
    await Promise.all(others);
    // A later tile gets a worker after the tasks that waited before it.
    await load({index} as any);
    expect(getInputs().map(input => input.zooms)).toEqual(Array(4).fill([1, 2, 3, 4]));
    expect((content as any).parts).toHaveLength(1);
  });

  test.each([
    ['the app reads tile content', false, null],
    ['a projected view', true, UTM_PROJECTION],
    ['a globe', true, 'globe']
  ])('decodes the tile as before when %s', async (_, enabled, projection) => {
    const {layers, workers} = await loadWithFakeWorker('run');
    const {bytesLoader, loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader, enabled, projection);
    const content = await layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)(
      {index} as any
    );
    expect(content).toBe(features);
    expect(bytesLoader.getTileData).not.toHaveBeenCalled();
    expect(workers.some(worker => worker.url.endsWith('tile-task-worker.js'))).toBe(false);
  });

  test('decodes the tile as before without workers, or with the workers turned off', async () => {
    for (const run of [
      async () => {
        vi.resetModules();
        return import('../src/globe-layers');
      },
      async () => {
        const {client, layers} = await loadWithFakeWorker('run');
        client.setFillWorkerEnabled(false);
        return layers;
      }
    ]) {
      const layers = await run();
      const {bytesLoader, loader, features} = await getTileLoaders();
      const [fills, tileTask] = getOptions(bytesLoader);
      const content = await layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)(
        {index} as any
      );
      expect(content).toBe(features);
      expect(bytesLoader.getTileData).not.toHaveBeenCalled();
    }
  });

  test('decodes the tile on the main thread when the worker fails, and later tiles too', async () => {
    const {layers, triangles, getTerminated} = await loadWithFakeWorker('fail');
    const {bytesLoader, loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const load = layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any);
    const content = await load({index} as any);
    expect(Array.isArray(content)).toBe(true);
    expect(content).toEqual(features);
    // The tile pool stopped, and then the fill pool, which the main-thread path uses, failed too.
    expect(getTerminated()).toBe(2);
    expect(triangles.getFillPolygonData(getRows(content))).toBeNull();
    // The failed pool is not used again: the next tile loads as before.
    expect(await load({index} as any)).toBe(features);
    expect(bytesLoader.getTileData).toHaveBeenCalledTimes(1);
  });

  test('decodes a tile whose input cannot go to a worker here, and keeps the worker', async () => {
    const {layers, getTerminated} = await loadWithFakeWorker('run');
    const {TileFeatures} = await import('../src/tile-features');
    const {log} = await import('@deck.gl/core');
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    // An app can give the MVT loader options that a worker cannot receive, such as a function.
    const appTiles = await getTileLoaders(undefined, {onFeature: () => {}});
    const [appFills, appTileTask] = getOptions(appTiles.bytesLoader);
    const loadApp = layers.getVectorTileLoader(source, appTiles.loader as any, undefined, appFills, appTileTask as any);
    for (let i = 0; i < 2; i++) {
      const content = await loadApp({index} as any);
      expect(Array.isArray(content)).toBe(true);
      expect(content).toEqual(appTiles.features);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    // The pool did not stop: a tile whose input a worker can receive still goes to it.
    expect(getTerminated()).toBe(0);
    const {bytesLoader, loader} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const content = await layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)(
      {index} as any
    );
    expect(content).toBeInstanceOf(TileFeatures);
  });

  test('reports a tile that the decoder cannot read as before', async () => {
    const {layers} = await loadWithFakeWorker('run');
    const {TileBytesLoader} = await import('../src/tile-task-loader');
    const bad = new Uint8Array([0x1a, 0xff, 0xff, 0xff]).buffer;
    const bytesLoader = {
      getTileData: async () => TileBytesLoader.parse(bad, {mvt: {coordinates: 'local'}, core: {worker: false}})
    };
    const [fills, tileTask] = getOptions(bytesLoader);
    await expect(
      layers.getVectorTileLoader(source, {} as any, undefined, fills, tileTask as any)({index} as any)
    ).rejects.toThrow();
  });

  test('keeps the content of an app fetch that decodes the tile itself', async () => {
    const {layers} = await loadWithFakeWorker('run');
    const {loader, features} = await getTileLoaders();
    const [fills, tileTask] = getOptions({getTileData: async () => features});
    expect(
      await layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)({index} as any)
    ).toBe(features);
  });

  test('removes cancelled tiles from the queue and drops the results of active ones', async () => {
    let release!: () => void;
    const result = new Promise<void>(resolve => {
      release = resolve;
    });
    const waitForResult = vi.fn(() => result);
    // 2 tile workers.
    const {layers, workers, getTerminated} = await loadWithFakeWorker('run', 4, undefined, waitForResult);
    const {TileFeatures} = await import('../src/tile-features');
    const {bytesLoader, loader} = await getTileLoaders();
    const [fills, tileTask] = getOptions(bytesLoader);
    const load = (signal?: AbortSignal) =>
      layers.getVectorTileLoader(source, loader as any, undefined, fills, tileTask as any)({index, signal} as any);
    const active = new AbortController();
    const queued = new AbortController();
    const requests = [load(active.signal), load(), load(queued.signal), load()];
    try {
      await vi.waitFor(() => expect(waitForResult).toHaveBeenCalledTimes(2));
      queued.abort();
      // A tile still in the queue leaves it at once.
      expect(await requests[2]).toBeNull();
      active.abort();
    } finally {
      release();
    }
    const contents = await Promise.all(requests);
    expect(contents[0]).toBeNull();
    expect(contents[1]).toBeInstanceOf(TileFeatures);
    expect(contents[3]).toBeInstanceOf(TileFeatures);
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(3);
    // The workers stay valid.
    expect(getTerminated()).toBe(0);
  });
});

describe('VectorTileLoader', () => {
  /** Loads the bytes of a tile through loaders.gl, as a `StyledMVTLayer` does without a tile task. */
  async function loadTile({bytes, mvt, core, signal}: {
    bytes?: ArrayBuffer;
    mvt?: Record<string, unknown>;
    core?: Record<string, unknown>;
    signal?: AbortSignal;
  } = {}): Promise<any> {
    const {parse} = await import('@loaders.gl/core');
    const {VectorTileLoader} = await import('../src/tile-task-loader');
    return parse(bytes ?? (await getTileBytes()), VectorTileLoader as any, getLoadOptions(mvt, core, signal));
  }

  /** The same tile from the loader of loaders.gl, on the main thread. */
  async function loadExpectedTile(bytes?: ArrayBuffer): Promise<any> {
    const {parse} = await import('@loaders.gl/core');
    const {MVTLoader} = await import('@loaders.gl/tiles/mvt');
    return parse(bytes ?? (await getTileBytes()), MVTLoader, getLoadOptions(undefined, {worker: false}));
  }

  async function getTileBytes(): Promise<ArrayBuffer> {
    const {encodeBoxTile} = await import('./fixtures/mvt-test-tile');
    return encodeBoxTile([-40, -20, 40, 20]).slice().buffer;
  }

  function getLoadOptions(mvt?: Record<string, unknown>, core?: Record<string, unknown>, signal?: AbortSignal) {
    const tileIndex = {x: 0, y: 0, z: 0};
    return {mvt: {shape: 'geojson-table', coordinates: 'local', tileIndex, ...mvt}, core, signal} as any;
  }

  test('decodes a tile in the tile worker, with the result of MVTLoader', async () => {
    const {workers} = await loadWithFakeWorker('run');
    const table = await loadTile();
    expect(table).toStrictEqual(await loadExpectedTile());
    expect(table.features).toHaveLength(1);
    expect(workers.map(worker => worker.url.split('/').pop())).toEqual(Array(2).fill('tile-task-worker.js'));
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(1);
  });

  test('decodes a tile on the main thread with core.worker false', async () => {
    const {workers} = await loadWithFakeWorker('run');
    expect(await loadTile({core: {worker: false}})).toStrictEqual(await loadExpectedTile());
    expect(workers).toHaveLength(0);
  });

  test.each(['fail', 'fail-start'] as const)('decodes tiles on the main thread when the workers %s', async mode => {
    const {workers, getTerminated} = await loadWithFakeWorker(mode);
    const expected = await loadExpectedTile();
    expect(await loadTile()).toStrictEqual(expected);
    expect(getTerminated()).toBe(1);
    // The failed pool is not used again.
    const count = workers.length;
    expect(await loadTile()).toStrictEqual(expected);
    expect(workers).toHaveLength(count);
  });

  test('decodes tiles on the main thread where no worker can start', async () => {
    vi.resetModules();
    expect(typeof Worker).toBe('undefined');
    expect(await loadTile()).toStrictEqual(await loadExpectedTile());
  });

  test('decodes a tile whose options cannot go to a worker on the main thread', async () => {
    const {workers, getTerminated} = await loadWithFakeWorker('run');
    const {log} = await import('@deck.gl/core');
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    expect(await loadTile({mvt: {onFeature: () => {}}})).toStrictEqual(await loadExpectedTile());
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(workers).toHaveLength(0);
    // The next tile still goes to a worker.
    await loadTile();
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(1);
    expect(getTerminated()).toBe(0);
  });

  test('gives no features for a tile without bytes, and starts no worker for it', async () => {
    const {workers} = await loadWithFakeWorker('run');
    const table = await loadTile({bytes: new ArrayBuffer(0)});
    expect(table).toStrictEqual(await loadExpectedTile(new ArrayBuffer(0)));
    expect(table.features).toEqual([]);
    expect(workers).toHaveLength(0);
  });

  test('rejects for a tile that the decoder cannot read, as MVTLoader does', async () => {
    const {getTerminated} = await loadWithFakeWorker('run');
    const getBytes = () => new Uint8Array([0x1a, 0xff, 0xff, 0xff]).buffer;
    const error = await loadExpectedTile(getBytes()).catch(reason => reason);
    expect(error).toBeInstanceOf(Error);
    await expect(loadTile({bytes: getBytes()})).rejects.toThrow(error.message);
    // The worker stays valid for the next tile.
    expect(getTerminated()).toBe(0);
    expect(await loadTile()).toStrictEqual(await loadExpectedTile());
  });

  test('rejects for a cancelled tile, and does not decode it on the main thread', async () => {
    let release!: () => void;
    const result = new Promise<void>(resolve => {
      release = resolve;
    });
    const waitForResult = vi.fn(() => result);
    // 2 tile workers.
    const {workers, getTerminated} = await loadWithFakeWorker('run', 4, undefined, waitForResult);
    const expected = await loadExpectedTile();
    const {MVTGeoJSONLoaderWithParser} = await import('@loaders.gl/tiles/mvt-geojson-loader');
    const decode = vi.spyOn(MVTGeoJSONLoaderWithParser, 'parseSync');
    const active = new AbortController();
    const queued = new AbortController();
    const requests = [active.signal, undefined, queued.signal, undefined].map(signal => loadTile({signal}));
    const settled = Promise.allSettled(requests);
    try {
      await vi.waitFor(() => expect(waitForResult).toHaveBeenCalledTimes(2));
      queued.abort();
      // A tile still in the queue leaves it at once.
      await expect(requests[2]).rejects.toThrow(/abort/i);
      active.abort();
    } finally {
      release();
    }
    const tiles = await settled;
    expect(tiles.map(({status}) => status)).toEqual(['rejected', 'fulfilled', 'rejected', 'fulfilled']);
    expect((tiles[3] as PromiseFulfilledResult<unknown>).value).toStrictEqual(expected);
    expect(workers.flatMap(worker => worker.inputs)).toHaveLength(3);
    // The worker reads the tile with its own reader: each call here is of the main thread.
    expect(decode).not.toHaveBeenCalled();
    decode.mockRestore();
    expect(getTerminated()).toBe(0);
  });
});
