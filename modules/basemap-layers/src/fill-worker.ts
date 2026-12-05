// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {TaskRunner, type InitializedTask} from '@math.gl/tasks';
import {FillTask} from './fill-task';
import {ProjectedFillTask, type ProjectedFillInput} from './projected-fill-task';
import {
  flattenFillPolygons,
  getTileFillPolygons,
  setFillTriangles,
  type FillProjection
} from './fill-triangles';
import type {FillTaskResult} from './fill-task';
import {flattenPaths, getTilePaths, setProjectedPaths} from './path-positions';

/**
 * The fewest and the most workers that triangulate fills (see `getFillWorkerCount`). Tiles arrive
 * in bursts, and one tile can take a few hundred milliseconds of earcut; two workers let a small
 * tile pass a large one.
 */
const MIN_FILL_WORKERS = 2;
const MAX_FILL_WORKERS = 4;

/**
 * The count of workers that triangulate fills: a worker for each core past two, from
 * `MIN_FILL_WORKERS` to `MAX_FILL_WORKERS`. One core is left to the main thread and one to the
 * workers that decode the tiles.
 */
function getFillWorkerCount(): number {
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 0;
  return Math.min(MAX_FILL_WORKERS, Math.max(MIN_FILL_WORKERS, cores - 2));
}

/** Whether fills are triangulated in workers where workers are available. For tests. */
let workerEnabled = true;

/**
 * Whether tiles loaded from now on have their fills triangulated in workers, where they can start
 * (`true`, the default), or on the main thread by deck.gl. For tests.
 */
export function setFillWorkerEnabled(enabled: boolean): void {
  workerEnabled = enabled;
}

/** The task of a pool: tile-local fills, or the fills of projected views. */
type FillWorkerTask = typeof FillTask | typeof ProjectedFillTask;

/** One worker, with the operations sent to it in order. */
type FillWorkerSlot = {
  task: Promise<InitializedTask<FillWorkerTask>>;
  queue: Promise<unknown>;
  pending: number;
};

/**
 * A pool of workers that triangulate the fills of vector tiles with one task. If one cannot start
 * (a bundle that does not emit it, a content security policy without `worker-src`) or fails, the
 * tiles are drawn as before: deck.gl triangulates their fills on the main thread.
 */
class FillWorker {
  failed = false;
  private readonly count = getFillWorkerCount();
  private readonly runner = new TaskRunner({maxConcurrency: this.count});
  private readonly slots: FillWorkerSlot[];

  constructor(task: FillWorkerTask) {
    this.slots = Array.from({length: this.count}, () => ({
      task: this.runner.initializeTask(task, {}, {execution: 'worker'}),
      queue: Promise.resolve(),
      pending: 0
    }));
  }

  /**
   * Triangulates the polygons of a tile's fills in the worker with the fewest pending tiles, and
   * keeps their triangles for the fill sublayers (see `getFillPolygonData`). With a projection,
   * the polygons are longitude/latitude, and the worker converts them to the projection; it also
   * converts `paths`, and keeps their positions for the path sublayers (see
   * `getPathPositionData`).
   */
  triangulate(
    polygons: number[][][][],
    projection: FillProjection | null,
    paths: number[][][] = []
  ): Promise<void> {
    const slot = this.slots.reduce((a, b) => (b.pending < a.pending ? b : a));
    slot.pending++;
    const operation = slot.queue.then(async () => {
      if (this.failed) return;
      let result: FillTaskResult;
      try {
        const input: ProjectedFillInput = flattenFillPolygons(polygons);
        if (projection) {
          input.projection = projection;
          if (paths.length > 0) {
            input.paths = flattenPaths(paths);
          }
        }
        const task = await slot.task;
        result = await task.runTask(input, {
          inputOwnership: 'transfer',
          outputOwnership: 'transfer'
        });
      } catch {
        this.failed = true;
        void this.runner.terminate().catch(() => {});
        return;
      }
      // A polygon the worker could not triangulate is drawn as before.
      if ('triangles' in result) {
        setFillTriangles(polygons, result.triangles);
        if (result.paths) {
          setProjectedPaths(paths, result.paths);
        }
      }
    });
    slot.queue = operation.finally(() => {
      slot.pending--;
    });
    return operation;
  }
}

/**
 * The shared pools, once started, by task: the map pool for tile-local fills, and the projected
 * pool, which also loads the math.gl projection code, for the fills of projected views. Each
 * starts with the first tile that needs it. `null` where a pool cannot start.
 */
const fillWorkers = new Map<FillWorkerTask, FillWorker | null>();

/** The shared pool of a task, or `null` where fills are triangulated on the main thread. */
function getFillWorker(task: FillWorkerTask): FillWorker | null {
  if (!workerEnabled || typeof Worker === 'undefined') {
    return null;
  }
  let fillWorker = fillWorkers.get(task);
  if (fillWorker === undefined) {
    try {
      // Bundlers emit each worker from the literal `new URL` in its task. The CommonJS build has
      // no `import.meta.url` and throws here.
      fillWorker = new FillWorker(task);
    } catch {
      fillWorker = null;
    }
    fillWorkers.set(task, fillWorker);
  }
  return fillWorker?.failed ? null : fillWorker;
}

/**
 * Triangulates the fills of a vector tile's features in a worker: the polygons of the features of
 * `sourceLayers`, or of all features when it is null. The features are tile-local, or, with the
 * projection of a projected view, longitude/latitude (see `getTileFeaturesInLngLat`). In a
 * projected view, the worker also converts the lines and rings of the features of
 * `pathSourceLayers` (null for all, `undefined` for none) to the projection. Resolves when their
 * triangles and positions are kept, or at once where no worker can start; a sublayer whose rows
 * have nothing from the worker is drawn on the main thread, as before.
 */
export async function triangulateTileFills(
  features: unknown,
  sourceLayers: ReadonlySet<string> | null,
  projection: FillProjection | null = null,
  pathSourceLayers?: ReadonlySet<string> | null
): Promise<void> {
  if (!Array.isArray(features)) {
    return;
  }
  const worker = getFillWorker(projection ? ProjectedFillTask : FillTask);
  if (!worker) {
    return;
  }
  const polygons = getTileFillPolygons(features, sourceLayers);
  const paths =
    projection && pathSourceLayers !== undefined ? getTilePaths(features, pathSourceLayers) : [];
  if (polygons.length > 0 || paths.length > 0) {
    await worker.triangulate(polygons, projection, paths);
  }
}
