// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {parse} from '@loaders.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {getTileTaskPool} from './fill-worker';
import {getFilterZoom} from './style-accessor';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {getBoundGlobalState} from './style-expression';
import type {TileDecodeOptions} from './tile-decode';
import {TileFeatures} from './tile-features';
import {getTileFilterKey, TileFilters} from './tile-filter';
import type {TileTaskFilterGroup} from './tile-task';

const TILE_BYTES_SHAPE = 'tangram-tile-bytes';

/** The bytes of a vector tile, and the options its loader got, for the tile worker. */
export type TileBytes = {
  shape: typeof TILE_BYTES_SHAPE;
  bytes: ArrayBuffer;
  /** The loader options, merged as `MVTLoader` gets them. */
  options: {mvt?: TileDecodeOptions} & Record<string, unknown>;
};

const {
  preload: _preload,
  serializeWorkerResult: _serialize,
  deserializeWorkerResult: _deserialize,
  workerSourceNode: _workerSourceNode,
  ...mvtLoaderMetadata
} = MVTLoader as typeof MVTLoader & Record<string, unknown>;

/**
 * A loader that is selected for a tile as `MVTLoader` is, with its options, and that keeps the
 * tile's bytes in place of decoding them, for the tile worker (see `loadTileWithTask`). The tile
 * is fetched as before: with the layer's `fetch`, the protocols, PMTiles archives and
 * `transformRequest`.
 */
export const TileBytesLoader = {
  ...mvtLoaderMetadata,
  name: 'Mapbox Vector Tile (bytes for the tile worker)',
  worker: false,
  parse: async (arrayBuffer: ArrayBuffer, options?: Record<string, unknown>): Promise<TileBytes> => ({
    shape: TILE_BYTES_SHAPE,
    bytes: arrayBuffer,
    options: options || {}
  })
};

/** Whether a tile loader returned the bytes of `TileBytesLoader`. */
export function isTileBytes(data: unknown): data is TileBytes {
  return Boolean(data) && (data as TileBytes).shape === TILE_BYTES_SHAPE;
}

/**
 * The filter groups of the style layers of a source (see `TileTaskFilterGroup`): one for each
 * source layer, filter and global state. A filter whose global state cannot be sent to a worker
 * is left out; such a style layer is filtered on the main thread. With `zooms`, so are the style
 * layers that do not draw at these filter zooms (see `isDrawnAtFilterZooms`).
 */
export function getTileTaskGroups(
  styleLayers: readonly BasemapStyleLayer[],
  zooms?: readonly number[]
): TileTaskFilterGroup[] {
  const filters = new TileFilters();
  const groups = new Map<string, TileTaskFilterGroup>();
  for (const styleLayer of styleLayers) {
    if (zooms && !isDrawnAtFilterZooms(styleLayer, zooms)) {
      continue;
    }
    const snapshot = filters.getSnapshot(styleLayer);
    const key = getTileFilterKey(styleLayer, snapshot);
    if (key === undefined) {
      continue;
    }
    let group = groups.get(key);
    if (!group) {
      group = {key, fill: false};
      if (styleLayer['source-layer'] !== undefined) {
        group.sourceLayer = styleLayer['source-layer'];
      }
      if (styleLayer.filter !== undefined) {
        // The contents that the filter cache compares, which a worker can always receive.
        group.filter = JSON.parse(snapshot);
        const globalState = getBoundGlobalState(styleLayer.filter);
        if (globalState) {
          group.globalState = JSON.parse(JSON.stringify(globalState));
        }
      }
      groups.set(key, group);
    }
    group.fill ||= styleLayer.type === 'fill';
  }
  return [...groups.values()];
}

/**
 * Whether a style layer draws at a view zoom whose filter zoom (the integer part, see
 * `getFilterZoom`) is one of `zooms`. The worker does not run the filters of the other layers: if
 * the tile draws at such a zoom, the main thread runs them (see `TileFilterPass`).
 */
function isDrawnAtFilterZooms(styleLayer: BasemapStyleLayer, zooms: readonly number[]): boolean {
  const minZoom = Math.min(...zooms);
  const maxZoom = Math.max(...zooms) + 1;
  return (styleLayer.minzoom ?? 0) < maxZoom && (styleLayer.maxzoom ?? Infinity) > minZoom;
}

/**
 * The integer zooms at which the worker runs the filters for a tile of zoom `z`. With the style
 * zoom of the view when the tile was requested (`viewZoom`), the filter zoom of that view and the
 * next one: the tile draws first at that zoom, and then perhaps after a zoom in. Without it, the
 * tile's zoom and the next two. At other zooms the filters run on the main thread.
 */
export function getTileFilterZooms(z: number, viewZoom?: number): number[] {
  if (viewZoom !== undefined && Number.isFinite(viewZoom)) {
    const zoom = getFilterZoom(viewZoom);
    return [zoom, zoom + 1];
  }
  return [z, z + 1, z + 2];
}

/** Whether the warning of `canSendToWorker` was given. */
let warnedUncloneableOptions = false;

/**
 * Whether a worker can receive the `mvt` loader options of a tile. An app can give options that
 * a structured clone cannot copy, such as functions; such a tile is decoded on the main thread, and
 * the tile worker continues for the other tiles. Warns once.
 */
function canSendToWorker(mvt: TileDecodeOptions): boolean {
  try {
    structuredClone(mvt);
    return true;
  } catch (error) {
    if (!warnedUncloneableOptions) {
      warnedUncloneableOptions = true;
      log.warn(
        '[BasemapLayer] The MVT loader options cannot go to a worker; such tiles are decoded on the ' +
          `main thread (${String(error)})`
      )();
    }
    return false;
  }
}

/**
 * The content of a vector tile from its bytes: the tile worker decodes and filters it (see
 * `TileTask`), and the main thread keeps a `TileFeatures`. Where no worker can start, after a
 * worker failed, when a worker cannot receive the tile's loader options (see `canSendToWorker`), or
 * when the worker cannot read the tile, the tile is decoded here, as
 * `MVTLoader` decodes it. Null when the tile was cancelled before the worker returned.
 */
export async function loadTileWithTask(
  data: TileBytes,
  styleLayers: readonly BasemapStyleLayer[],
  signal?: AbortSignal,
  getPriority?: () => number,
  viewZoom?: number
): Promise<TileFeatures | any[] | null> {
  const mvt = (data.options.mvt || {}) as TileDecodeOptions;
  const pool = data.bytes.byteLength > 0 && canSendToWorker(mvt) ? getTileTaskPool() : null;
  if (pool) {
    const zooms = getTileFilterZooms(mvt.tileIndex?.z ?? 0, viewZoom);
    const groups = getTileTaskGroups(styleLayers, zooms);
    // The main thread keeps the bytes; the worker gets a copy.
    const result = await pool.run(
      () => ({bytes: data.bytes.slice(0), mvt, groups, zooms}),
      signal,
      getPriority
    );
    if (signal?.aborted) {
      return null;
    }
    if (result && !('error' in result)) {
      return new TileFeatures(data.bytes, mvt, result);
    }
  }
  // Decoded as before. A tile that the decoder cannot read fails here, as before.
  const table = (await parse(data.bytes, MVTLoader, data.options as any)) as any;
  return table?.shape === 'geojson-table' ? table.features : table;
}
