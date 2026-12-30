// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import type {GeoJSONVT, GeoJSONVTOptions} from '@maplibre/geojson-vt';
import {TaskRunner, type InitializedTask} from '@math.gl/tasks';
import {compileGeoJsonExpressions, type GeoJsonExpressions} from './geojson-expressions';
import {createTileIndex, cutTile, decodeTile, GEOJSON_TILE_EXTENT} from './geojson-tiler';
import type {GeoJsonWorkerRequest} from './geojson-worker';
import {GeoJsonTask} from './geojson-task';
import type {GeoJsonTaskResult} from './geojson-task';
import type {BasemapSource} from './style-resolver';

/** The size of a GeoJSON source's tiles in pixels, fixed in MapLibre GL JS. */
const GEOJSON_TILE_SIZE = 512;

/** The default `maxzoom` of a GeoJSON source, as in the style specification. */
const GEOJSON_DEFAULT_MAXZOOM = 18;

/** The highest zoom geojson-vt tiles at. */
const GEOJSON_VT_MAX_ZOOM = 24;

/** The highest zoom geojson-vt makes clusters at. */
const GEOJSON_VT_MAX_CLUSTER_ZOOM = 30;

/** Tile units per pixel of a GeoJSON tile. */
const TILE_UNITS_PER_PIXEL = GEOJSON_TILE_EXTENT / GEOJSON_TILE_SIZE;

/** Whether a source is a GeoJSON source whose data has been resolved to a GeoJSON object. */
export function isGeoJsonSource(source: BasemapSource | undefined): boolean {
  return (
    source?.type === 'geojson' &&
    Boolean(source.data) &&
    typeof source.data === 'object' &&
    !Array.isArray(source.data)
  );
}

/** The deepest zoom a GeoJSON source is tiled at; deeper views overzoom its tiles. */
export function getGeoJsonMaxZoom(source: BasemapSource): number {
  const maxzoom = getNumber(source.maxzoom, GEOJSON_DEFAULT_MAXZOOM);
  return Math.max(0, Math.min(Math.round(maxzoom), GEOJSON_VT_MAX_ZOOM));
}

/** A finite number, or `fallback`. */
function getNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * geojson-vt options for a GeoJSON source, as MapLibre GL JS 6 sets them: `buffer` and
 * `tolerance` are given in pixels of a 512 pixel tile, and the source's `maxzoom` is the deepest
 * zoom tiled. `lineMetrics` adds each tiled line's part of its whole line to its properties, as in
 * MapLibre. The functions for `clusterProperties` are not in these options, which go to the worker
 * (see `compileGeoJsonExpressions`).
 */
export function getGeoJsonVtOptions(source: BasemapSource): GeoJSONVTOptions {
  const maxZoom = getGeoJsonMaxZoom(source);
  const generateId = Boolean(source.generateId);
  const promoteId = typeof source.promoteId === 'string' ? source.promoteId : undefined;
  const options: GeoJSONVTOptions = {
    maxZoom,
    extent: GEOJSON_TILE_EXTENT,
    buffer: getNumber(source.buffer, 128) * TILE_UNITS_PER_PIXEL,
    tolerance: getNumber(source.tolerance, 0.375) * TILE_UNITS_PER_PIXEL,
    generateId,
    // geojson-vt rejects `promoteId` together with `generateId`, and MapLibre then draws nothing
    // of the source. Here the features have the generated ids, and `promoteId` names only the ids of
    // their states (see `getFeatureStateId`), as for a `promoteId` by source layer.
    promoteId: generateId ? undefined : promoteId,
    // Each tiled line records its part of the whole line, which `line-gradient` draws by.
    lineMetrics: Boolean(source.lineMetrics)
  };
  if (source.cluster) {
    // As in MapLibre GL JS, a `clusterMaxZoom` or a `clusterRadius` of 0 is one that is not set.
    const clusterMaxZoom = getNumber(source.clusterMaxZoom, 0);
    options.cluster = true;
    options.clusterOptions = {
      // The cluster index holds a level per zoom: bounded, so that a style value cannot make it
      // build millions.
      maxZoom: clusterMaxZoom
        ? Math.max(0, Math.min(Math.round(clusterMaxZoom), GEOJSON_VT_MAX_CLUSTER_ZOOM))
        : maxZoom - 1,
      minPoints: Math.max(2, getNumber(source.clusterMinPoints, 2)),
      extent: GEOJSON_TILE_EXTENT,
      radius: (getNumber(source.clusterRadius, 0) || 50) * TILE_UNITS_PER_PIXEL,
      log: false,
      generateId
    };
  }
  return options;
}

/** The compiled expressions of each source. */
const compiledExpressions = new WeakMap<BasemapSource, GeoJsonExpressions>();

/** The compiled expressions of a source. Throws if one of them is not valid. */
function getGeoJsonExpressions(source: BasemapSource): GeoJsonExpressions {
  let expressions = compiledExpressions.get(source);
  if (!expressions) {
    expressions = compileGeoJsonExpressions(source);
    compiledExpressions.set(source, expressions);
  }
  return expressions;
}

/** Whether data is a GeoJSON FeatureCollection. */
function isFeatureCollection(data: unknown): data is {type: string; features: unknown[]} {
  const {type, features} = (data || {}) as {type?: string; features?: unknown};
  return type === 'FeatureCollection' && Array.isArray(features);
}

/**
 * Whether the worker can index a source. It has no expression engine, which would make it more than
 * three times as large. The main thread evaluates the `filter` and the `map` expressions of
 * `clusterProperties` while it sends the features, and the worker reduces the values with operators
 * only (see `CLUSTER_REDUCERS`). Throws if an expression of the source is not valid.
 */
function canIndexInWorker(source: BasemapSource): boolean {
  const {clusterProperties} = getGeoJsonExpressions(source);
  return !clusterProperties || (clusterProperties.operators !== null && isFeatureCollection(source.data));
}

/**
 * How many coordinate positions of a FeatureCollection go to the worker in one message. Posting
 * copies the features on the main thread, so a large source goes in batches, with the main thread
 * free to draw between them.
 */
const POSITIONS_PER_BATCH = 100_000;

/**
 * The positions that a feature with fewer ones counts as. The copy of a point with some properties
 * and the expressions of the source take the time of about this many positions.
 */
const MIN_POSITIONS_PER_FEATURE = 10;

/** How a GeoJSON source's tiles are cut, for the view they are drawn in. */
export type GeoJsonTileOptions = {
  /**
   * Whether what lies past the edges of the Web Mercator world, at +-85.0511 degrees, is dropped
   * and cut, and not clamped onto them as geojson-vt and MapLibre GL JS do (see
   * `clipFeaturesToMercatorRange`): for views that show latitudes past them, projected views and
   * globes. A Web Mercator view does not show them.
   */
  clipToMercatorRange?: boolean;
};

/** The sources that have warned of features past the edges of the Web Mercator world. */
const warnedSources = new WeakSet<BasemapSource>();

/** Warns, once per source, that features past the edges of the Web Mercator world are not drawn. */
function warnOutside(source: BasemapSource, outside: number | undefined): void {
  if (!outside || warnedSources.has(source)) {
    return;
  }
  warnedSources.add(source);
  log.warn(
    '[BasemapLayer] GeoJSON features past +-85.051129 degrees of latitude, the edge of Web ' +
      `Mercator tiles, are cut at that latitude (features cut in this source: ${outside})`
  )();
}

/** Whether GeoJSON sources are tiled in a worker where workers are available. For tests. */
let workerEnabled = true;

/**
 * Whether tiles requested from now on are cut in a worker, where one can start (`true`, the
 * default), or on the main thread. For tests.
 */
export function setGeoJsonWorkerEnabled(enabled: boolean): void {
  workerEnabled = enabled;
}

/**
 * The worker that indexes GeoJSON sources and cuts their tiles, shared by all of them. If it
 * cannot start (a bundle that does not emit it, a content security policy without `worker-src`)
 * or fails, its requests, and every later one, are cut on the main thread instead.
 */
class GeoJsonWorker {
  failed = false;
  private readonly runner = new TaskRunner();
  private readonly resource: Promise<InitializedTask<typeof GeoJsonTask>>;
  private queue: Promise<void> = Promise.resolve();
  private nextId = 0;
  /** Each source's index in the worker, without clipping (0) and with it (1). */
  private sources = [0, 1].map(
    () => new WeakMap<BasemapSource, {id: number; sent: Promise<void>}>()
  );
  private registry = new FinalizationRegistry<number>(id =>
    void this.post({type: 'remove', source: id})
  );

  constructor() {
    this.resource = this.runner.initializeTask(GeoJsonTask, {}, {execution: 'worker'});
  }

  /** Cuts a tile of `source` in the worker, sending the source's data first if it is new. */
  async getTileFeatures(
    source: BasemapSource,
    index: {x: number; y: number; z: number},
    clip: boolean
  ): Promise<Record<string, unknown>[]> {
    const sources = this.sources[Number(clip)];
    let entry = sources.get(source);
    if (!entry) {
      const id = this.nextId++;
      entry = {id, sent: this.sendSource(id, source, clip)};
      sources.set(source, entry);
      this.registry.register(source, id);
    }
    await entry.sent;
    if (this.failed) {
      return getMainThreadTileFeatures(source, index, clip);
    }
    const request = this.nextId++;
    const result = await this.post({type: 'tile', source: entry.id, request, ...index});
    if (this.failed || !result) return getMainThreadTileFeatures(source, index, clip);
    if ('error' in result) throw new Error(result.error);
    if (!result.tile) throw new Error('GeoJSON worker returned no tile');
    return decodeTile(result.tile);
  }

  /**
   * Sends a source's data and options. A FeatureCollection's features go in batches, yielding to
   * the main thread between them; the worker builds the index when the last one arrives. The
   * features that the source's `filter` rejects are not sent.
   */
  private async sendSource(id: number, source: BasemapSource, clip: boolean): Promise<void> {
    const {data} = source;
    const {filter, clusterProperties} = getGeoJsonExpressions(source);
    const index = async (message: {data?: unknown}) => {
      const result = await this.post({
        type: 'index',
        source: id,
        options: getGeoJsonVtOptions(source),
        clipToMercatorRange: clip,
        clusterOperators: clusterProperties?.operators ?? undefined,
        ...message
      });
      warnOutside(source, result && 'outside' in result ? result.outside : 0);
    };
    if (!isFeatureCollection(data)) {
      await index({data});
      return;
    }
    let batch: unknown[] = [];
    let clusterValues: Record<string, unknown>[] = [];
    let positions = 0;
    const sendBatch = () =>
      this.post({
        type: 'features',
        source: id,
        features: batch,
        ...(clusterProperties && {clusterValues})
      });
    for (const feature of data.features) {
      if (filter && !filter(feature)) {
        // The evaluation takes about the time of one position.
        positions++;
      } else {
        const {geometry, properties} = (feature || {}) as {
          geometry?: unknown;
          properties?: Record<string, unknown> | null;
        };
        batch.push(feature);
        if (clusterProperties) {
          clusterValues.push(clusterProperties.map(properties));
        }
        positions += Math.max(MIN_POSITIONS_PER_FEATURE, countPositions(geometry));
      }
      if (positions >= POSITIONS_PER_BATCH) {
        await sendBatch();
        batch = [];
        clusterValues = [];
        positions = 0;
        await yieldToMainThread();
        if (this.failed) {
          return;
        }
      }
    }
    await sendBatch();
    await index({});
  }

  /** Serialize operations to avoid overflowing the resource's bounded job queue. */
  private post(message: GeoJsonWorkerRequest): Promise<GeoJsonTaskResult | undefined> {
    const operation = this.queue.then(async () => {
      if (this.failed) return undefined;
      try {
        const resource = await this.resource;
        // The tile can reference properties owned by the retained index.
        return await resource.runTask(message, {inputOwnership: 'copy', outputOwnership: 'copy'});
      } catch {
        this.failed = true;
        void this.runner.terminate().catch(() => {});
        return undefined;
      }
    });
    this.queue = operation.then(() => {});
    return operation;
  }
}

/** The number of positions in a GeoJSON geometry's coordinates, to size the batches sent. */
function countPositions(geometry: unknown): number {
  const {type, coordinates, geometries} = (geometry || {}) as {
    type?: string;
    coordinates?: unknown;
    geometries?: unknown[];
  };
  if (type === 'GeometryCollection') {
    return (geometries || []).reduce<number>((sum, child) => sum + countPositions(child), 0);
  }
  const count = (value: unknown): number => {
    if (!Array.isArray(value)) {
      return 0;
    }
    if (typeof value[0] === 'number') {
      return 1;
    }
    let sum = 0;
    for (const child of value) {
      sum += count(child);
    }
    return sum;
  };
  return count(coordinates);
}

/** Resolves after the browser has had a turn to run other tasks, without timer throttling. */
function yieldToMainThread(): Promise<void> {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
}

/** The shared worker, once started; `null` where none can start. */
let geoJsonWorker: GeoJsonWorker | null | undefined;

/**
 * The shared worker, or `null` where GeoJSON is tiled on the main thread: where the platform has
 * no `Worker` (Node), where the worker could not be created or has failed, or when tests turned
 * workers off.
 */
function getGeoJsonWorker(): GeoJsonWorker | null {
  if (!workerEnabled || typeof Worker === 'undefined') {
    return null;
  }
  if (geoJsonWorker === undefined) {
    try {
      // Bundlers (Vite, webpack 5, esbuild with a plugin, Parcel) emit the worker and its imports
      // from this expression, which must stay literal. The CommonJS build has no `import.meta.url`
      // and throws here.
      geoJsonWorker = new GeoJsonWorker();
    } catch {
      geoJsonWorker = null;
    }
  }
  return geoJsonWorker?.failed ? null : geoJsonWorker;
}

/**
 * Each source's tile index on the main thread, without clipping (0) and with it (1), built when
 * its first tile is requested there.
 */
const tileIndexes = [0, 1].map(() => new WeakMap<BasemapSource, GeoJSONVT>());

/** Cuts a tile of a GeoJSON source on the main thread, building its index first if needed. */
function getMainThreadTileFeatures(
  source: BasemapSource,
  index: {x: number; y: number; z: number},
  clip: boolean
): Record<string, unknown>[] {
  const indexes = tileIndexes[Number(clip)];
  let tileIndex = indexes.get(source);
  if (!tileIndex) {
    const {filter, clusterProperties} = getGeoJsonExpressions(source);
    const options = getGeoJsonVtOptions(source);
    if (clusterProperties) {
      const {map, reduce} = clusterProperties;
      options.clusterOptions = {...options.clusterOptions, map, reduce};
    }
    // As in MapLibre GL JS, the filter is for the features of a FeatureCollection only.
    const data =
      filter && isFeatureCollection(source.data)
        ? {...source.data, features: source.data.features.filter(filter)}
        : source.data;
    const created = createTileIndex(data, options, clip);
    tileIndex = created.index;
    indexes.set(source, tileIndex);
    warnOutside(source, created.outside);
  }
  return decodeTile(cutTile(tileIndex, index.z, index.x, index.y));
}

/**
 * The features of one tile of a GeoJSON source, cut by geojson-vt as MapLibre GL JS cuts them, in
 * the normalized tile-local coordinates of decoded vector tiles: the existing vector tile path
 * then draws them as it draws vector tiles. The source is indexed, and its tiles cut, in a worker
 * where one can start and can index the source (see `canIndexInWorker`), and on the main thread
 * otherwise. Rejects if the source's data is not valid GeoJSON, or an expression of the source is
 * not valid.
 */
export async function getGeoJsonTileFeatures(
  source: BasemapSource,
  index: {x: number; y: number; z: number},
  {clipToMercatorRange = false}: GeoJsonTileOptions = {}
): Promise<Record<string, unknown>[]> {
  const worker = canIndexInWorker(source) ? getGeoJsonWorker() : null;
  return worker
    ? worker.getTileFeatures(source, index, clipToMercatorRange)
    : getMainThreadTileFeatures(source, index, clipToMercatorRange);
}
