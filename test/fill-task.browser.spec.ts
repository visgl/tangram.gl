// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {TaskRunner} from '@math.gl/tasks';
import {expect, test} from 'vitest';
import {FillTask} from '../modules/basemap-layers/src/fill-task';
import {flattenFillPolygons} from '../modules/basemap-layers/src/fill-triangles';
import {flattenPaths} from '../modules/basemap-layers/src/path-positions';
import {projectedFillWorkerTarget} from '../modules/basemap-layers/src/projected-fill-worker-target';

const transfer = {inputOwnership: 'transfer', outputOwnership: 'transfer'} as const;

test('the packaged map worker triangulates transferred tile positions', async () => {
  const runner = new TaskRunner();
  try {
    const resource = await runner.initializeTask({
      ...FillTask,
      worker: {
        url: new URL('/modules/basemap-layers/dist/fill-task-worker.js', location.origin).href,
        capabilities: FillTask.worker.capabilities
      }
    }, {}, {execution: 'worker'});
    const input = flattenFillPolygons([[[[0, 0], [0, 1], [1, 0], [0, 0]]]]);
    const result = await resource.runTask(input, transfer);
    expect(input.positions.byteLength).toBe(0);
    if ('error' in result) throw new Error(result.error);
    const {indices, positions, vertexStarts} = result.triangles;
    expect(Array.from(vertexStarts)).toEqual([0, 4]);
    const vertices = Array.from(indices, i => [positions[2 * i], positions[2 * i + 1]]);
    expect(vertices).toHaveLength(3);
    expect(vertices).toEqual(expect.arrayContaining([[0, 0], [0, 1], [1, 0]]));
    expect(result.triangles.projection).toBeUndefined();
  } finally {
    await runner.close();
  }
});

test('the packaged projected worker returns UTM triangles and path positions', async () => {
  const runner = new TaskRunner();
  try {
    const resource = await runner.initializeTask({
      ...projectedFillWorkerTarget,
      worker: {
        url: new URL('/modules/basemap-layers/dist/projected-fill-task-worker.js', location.origin).href,
        capabilities: projectedFillWorkerTarget.worker!.capabilities
      }
    }, {}, {execution: 'worker'});
    const crs = '+proj=utm +zone=32 +datum=WGS84 +units=m +no_defs';
    const input = {
      ...flattenFillPolygons([[[[9, 0], [9, 1], [10, 0], [9, 0]]]]),
      projection: {crs, unitsPerWorldUnit: [1e-5, 1e-5, 1e-5]},
      paths: flattenPaths([[[9, 0, 25], [9, 1, 35]]])
    };
    const result = await resource.runTask(input, transfer);
    expect(input.positions.byteLength).toBe(0);
    expect(input.paths.positions.byteLength).toBe(0);
    if ('error' in result) throw new Error(result.error);
    const {triangles, paths} = result;
    expect(triangles.projection).toBe(crs);
    expect(triangles.indices).toHaveLength(3);
    expect(triangles.positions[0]).toBeCloseTo(500000, 5);
    expect(triangles.positions[1]).toBeCloseTo(0, 5);
    expect(paths?.projection).toBe(crs);
    expect(Array.from(paths!.pathStarts)).toEqual([0, 2]);
    const [x0, y0, z0, x1, y1, z1] = paths!.positions;
    expect(x0).toBeCloseTo(500000, 5);
    expect(y0).toBeCloseTo(0, 5);
    expect(x1).toBeCloseTo(500000, 5);
    expect(y1).toBeCloseTo(110530.159, 2);
    expect([z0, z1]).toEqual([25, 35]);
  } finally {
    await runner.close();
  }
});

test('the packaged vector tile worker decodes, filters and triangulates a tile', async () => {
  const {encodeBoxTile} = await import('../modules/basemap-layers/test/fixtures/mvt-test-tile');
  const {TileTask} = await import('../modules/basemap-layers/src/tile-task');
  const {MVTLoader} = await import('@loaders.gl/tiles/mvt');
  const runner = new TaskRunner();
  try {
    const resource = await runner.initializeTask({
      ...TileTask,
      worker: {
        url: new URL('/modules/basemap-layers/dist/tile-task-worker.js', location.origin).href,
        capabilities: TileTask.worker.capabilities
      }
    }, {}, {execution: 'worker'});
    const bytes = encodeBoxTile([-40, -20, 40, 20]).slice().buffer;
    const result = await resource.runTask({
      bytes,
      mvt: {...MVTLoader.options.mvt, coordinates: 'local', tileIndex: {x: 0, y: 0, z: 0}},
      groups: [{key: 'shapes', sourceLayer: 'shapes', fill: true}],
      zooms: [0]
    } as any, transfer);
    expect(bytes.byteLength).toBe(0);
    if ('error' in result) throw new Error(result.error);
    expect(result.count).toBe(1);
    expect(result.layerNames).toEqual(['shapes']);
    expect(Array.from(result.selections[0].selections[0])).toEqual([0]);
    expect(result.fills?.triangles.indices).toHaveLength(6);
  } finally {
    await runner.close();
  }
});
