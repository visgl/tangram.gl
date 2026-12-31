// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {TaskRunner, type InitializedTask} from '@math.gl/tasks';
import {FillTask} from './fill-task';
import {projectedFillWorkerTarget} from './projected-fill-worker-target';
import type {ProjectedFillInput} from './projected-fill-task';
import {
  flattenFillPolygons,
  getTileFillPolygons,
  setFillTriangles,
  type FillProjection
} from './fill-triangles';
import type {FillTaskResult} from './fill-task';
import {flattenPaths, getTilePaths, setProjectedPaths} from './path-positions';
import {
  TileTask,
  type TileSliceInput,
  type TileSliceResult,
  type TileTaskInput,
  type TileTaskResult
} from './tile-task';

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

/** Whether fills are triangulated, and vector tiles decoded, in workers where workers are available. For tests. */
let workerEnabled = true;

/**
 * Whether tiles loaded from now on are decoded and filtered, and have their fills triangulated, in
 * workers, where they can start (`true`, the default), or on the main thread. For tests.
 */
export function setFillWorkerEnabled(enabled: boolean): void {
  workerEnabled = enabled;
}

/** The task of a pool: tile-local fills, the fills of projected views, or vector tiles. */
type PoolTask = typeof FillTask | typeof projectedFillWorkerTarget | typeof TileTask;

type PoolSlot = Promise<InitializedTask<any> | null>;

/**
 * A pool of retained workers that run one stateless task: each worker starts the task once and
 * runs it for many tiles. If a worker cannot start (a bundle that does not emit it, a content
 * security policy without `worker-src`) or fails, the pool stops, and its tiles are made on the
 * main thread, as before.
 */
class TaskPool {
  failed = false;
  private readonly count = getFillWorkerCount();
  private readonly runner = new TaskRunner({maxConcurrency: this.count});
  private readonly idle: PoolSlot[];
  /** The tiles that wait for a worker, in the order they arrived, with their priorities. */
  private readonly waiting = new Map<(slot: PoolSlot) => void, () => number>();

  constructor(task: PoolTask) {
    this.idle = Array.from({length: this.count}, () =>
      this.runner.initializeTask(task as any, {}, {execution: 'worker'}).catch(() => {
        this.fail();
        return null;
      })
    );
  }

  private fail(): void {
    if (!this.failed) {
      this.failed = true;
      void this.runner.terminate().catch(() => {});
    }
  }

  /**
   * Gives a free worker to the waiting tile of the lowest priority, read now; of tiles with the
   * same priority, to the one that arrived first.
   */
  private release(slot: PoolSlot): void {
    let next: ((slot: PoolSlot) => void) | null = null;
    let lowest = Infinity;
    for (const [start, getPriority] of this.waiting) {
      const priority = getPriority();
      if (next === null || priority < lowest) {
        next = start;
        lowest = priority;
      }
    }
    if (next) {
      this.waiting.delete(next);
      next(slot);
    } else {
      this.idle.push(slot);
    }
  }

  /**
   * Runs the task in the next available worker with the input that `getInput` makes when the
   * worker is free; its buffers are transferred both ways. Resolves with the output, or with null
   * when the tile was cancelled, when `getInput` throws, when no worker can start, or when the
   * worker fails (then the pool stops). While all workers are busy, the tile waits; `getPriority` orders the waiting
   * tiles (see `release`).
   */
  run<OutputT>(
    getInput: () => object,
    signal?: AbortSignal,
    getPriority: () => number = () => 0
  ): Promise<OutputT | null> {
    return new Promise(resolve => {
      const start = (slot: PoolSlot) => {
        void this.process<OutputT>(slot, getInput, signal)
          .then(resolve, () => resolve(null))
          .finally(() => {
            signal?.removeEventListener('abort', cancel);
            this.release(slot);
          });
      };
      const cancel = () => {
        this.waiting.delete(start);
        resolve(null);
      };
      signal?.addEventListener('abort', cancel, {once: true});
      const slot = this.idle.shift();
      if (slot) {
        start(slot);
      } else {
        this.waiting.set(start, getPriority);
      }
    });
  }

  private async process<OutputT>(
    slot: PoolSlot,
    getInput: () => object,
    signal?: AbortSignal
  ): Promise<OutputT | null> {
    const task = await slot;
    if (!task || this.failed || signal?.aborted) return null;
    // An input that cannot be made is a fault of this tile, not of the worker: the tile resolves
    // with null, and the pool continues.
    const input = getInput();
    let result: OutputT;
    try {
      // An abort during a task would invalidate this retained worker. Let that task finish
      // and discard its output. A tile still waiting for a worker can leave the queue at once.
      result = await task.runTask(input, {
        inputOwnership: 'transfer',
        outputOwnership: 'transfer'
      });
    } catch {
      this.fail();
      return null;
    }
    return signal?.aborted ? null : result;
  }
}

/**
 * Triangulates the polygons of a tile's fills in a worker of `pool`, and keeps their triangles for
 * the fill sublayers (see `getFillPolygonData`). With a projection, the polygons are
 * longitude/latitude, and the worker converts them to the projection; it also converts `paths`,
 * and keeps their positions for the path sublayers (see `getPathPositionData`).
 */
async function triangulate(
  pool: TaskPool,
  polygons: number[][][][],
  projection: FillProjection | null,
  paths: number[][][],
  signal?: AbortSignal,
  getPriority?: () => number
): Promise<void> {
  const result = await pool.run<FillTaskResult>(
    () => {
      const input: ProjectedFillInput = flattenFillPolygons(polygons);
      if (projection) {
        input.projection = projection;
        if (paths.length > 0) {
          input.paths = flattenPaths(paths);
        }
      }
      return input;
    },
    signal,
    getPriority
  );
  if (result && 'triangles' in result) {
    setFillTriangles(polygons, result.triangles);
    if (result.paths) {
      setProjectedPaths(paths, result.paths);
    }
  }
}

/**
 * The shared pools, once started, by task: the map pool for tile-local fills, the projected pool,
 * which also loads the math.gl projection code, for the fills of projected views, and the vector
 * tile pool (see `getTileTaskPool`). Each starts with the first tile that needs it. `null` where a
 * pool cannot start.
 */
const taskPools = new Map<PoolTask, TaskPool | null>();

/** The shared pool of a task, or `null` where its work is done on the main thread. */
function getTaskPool(task: PoolTask): TaskPool | null {
  if (!workerEnabled || typeof Worker === 'undefined') {
    return null;
  }
  let pool = taskPools.get(task);
  if (pool === undefined) {
    try {
      // Bundlers emit each worker from the literal `new URL` in its task. The CommonJS build has
      // no `import.meta.url` and throws here.
      pool = new TaskPool(task);
    } catch {
      pool = null;
    }
    taskPools.set(task, pool);
  }
  return pool?.failed ? null : pool;
}

/**
 * The pool of workers that decode, filter and triangulate vector tiles (see `TileTask`), or null
 * where no worker can start, after a worker failed, or with the workers turned off (see
 * `setFillWorkerEnabled`).
 */
export function getTileTaskPool(): {
  run: (
    input: () => TileTaskInput,
    signal?: AbortSignal,
    getPriority?: () => number
  ) => Promise<TileTaskResult | null>;
} | null {
  const pool = getTaskPool(TileTask);
  return pool && {run: (input, signal, getPriority) => pool.run<TileTaskResult>(input, signal, getPriority)};
}

/**
 * Cuts a tile out of the bytes of its ancestor in a worker of the vector tile pool. Resolves with null
 * where no worker can do it (see `getTileTaskPool`), or when `signal` cancels the tile.
 */
export async function sliceTileInWorker(
  input: () => TileSliceInput,
  signal?: AbortSignal,
  getPriority?: () => number
): Promise<TileSliceResult | null> {
  return (await getTaskPool(TileTask)?.run<TileSliceResult>(input, signal, getPriority)) ?? null;
}

/**
 * Triangulates the fills of a vector tile's features in a worker: the polygons of the features of
 * `sourceLayers`, or of all features when it is null. The features are tile-local, or, with the
 * projection of a projected view, longitude/latitude (see `getTileFeaturesInLngLat`). In a
 * projected view, the worker also converts the lines and rings of the features of
 * `pathSourceLayers` (null for all, `undefined` for none) to the projection. Resolves when their
 * triangles and positions are kept, or at once where no worker can start; a sublayer whose rows
 * have nothing from the worker is drawn on the main thread, as before. While all workers are
 * busy, the waiting tile of the lowest `getPriority` starts first.
 */
export async function triangulateTileFills(
  features: unknown,
  sourceLayers: ReadonlySet<string> | null,
  projection: FillProjection | null = null,
  pathSourceLayers?: ReadonlySet<string> | null,
  signal?: AbortSignal,
  getPriority?: () => number
): Promise<void> {
  if (signal?.aborted || !Array.isArray(features)) {
    return;
  }
  const pool = getTaskPool(projection ? projectedFillWorkerTarget : FillTask);
  if (!pool) {
    return;
  }
  const polygons = getTileFillPolygons(features, sourceLayers);
  const paths =
    projection && pathSourceLayers !== undefined ? getTilePaths(features, pathSourceLayers) : [];
  if (polygons.length > 0 || paths.length > 0) {
    await triangulate(pool, polygons, projection, paths, signal, getPriority);
  }
}
