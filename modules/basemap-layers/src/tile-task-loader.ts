// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {log} from '@deck.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {getFillCornerDistance} from './fill-corners';
import {getTileTaskPool} from './fill-worker';
import {getFilterZoom} from './style-accessor';
import type {BasemapSource, ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {getBoundGlobalState} from './style-expression';
import {decodeTileFeatures, type TileDecodeOptions} from './tile-decode';
import {TileFeatures, type TileZoomLoader} from './tile-features';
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
 * A loader that is selected for a tile as `MVTLoader` is, with its options, and that decodes the tile
 * as a table of GeoJSON features. `MVTLoader` decodes in a worker that loaders.gl loads from
 * unpkg.com: an app without access to that host, or with a content security policy, then has no
 * tiles. This loader decodes in the tile worker of this package, or on the main thread with
 * `core: {worker: false}` and where the worker cannot decode the tile. loaders.gl uses the worker of
 * the `mvt.workerUrl` option in place of this `parse`, as for `MVTLoader`.
 */
export const VectorTileLoader = {
  ...mvtLoaderMetadata,
  worker: false,
  parse: async (arrayBuffer: ArrayBuffer, options?: VectorTileLoaderOptions) => {
    const mvt = options?.mvt || {};
    return {
      shape: 'geojson-table',
      type: 'FeatureCollection',
      features:
        options?.core?.worker === false
          ? decodeTileFeatures(arrayBuffer, mvt)
          : await loadTileFeatures(arrayBuffer, mvt, options?.signal)
    };
  }
};

type VectorTileLoaderOptions = {
  mvt?: TileDecodeOptions;
  core?: {worker?: boolean | 'auto'};
  signal?: AbortSignal;
};

/**
 * The filter groups of the style layers of a source (see `TileTaskFilterGroup`): one for each
 * source layer, filter and global state. A filter whose global state cannot be sent to a worker
 * is left out; such a style layer is filtered on the main thread. With `zooms`, so are the style
 * layers that do not draw at these filter zooms (see `isDrawnAtFilterZooms`). `getCornerDistance`
 * gives the `fill-rounded-corner-distance` of a fill, or 0: the worker makes the arcs of these fills
 * (see `TileTaskCorners`), and not the triangles of their sharp corners. A fill that draws at
 * another zoom gets its polygons too if its filter is in a group: the worker runs a filter that does
 * not read the zoom only once (see `TileFeatures.prepareForZoom`).
 */
export function getTileTaskGroups(
  styleLayers: readonly BasemapStyleLayer[],
  zooms?: readonly number[],
  getCornerDistance?: (styleLayer: BasemapStyleLayer) => number
): TileTaskFilterGroup[] {
  const filters = new TileFilters();
  const groups = new Map<string, TileTaskFilterGroup>();
  const laterFills: BasemapStyleLayer[] = [];
  let hasCorners = false;
  for (const styleLayer of styleLayers) {
    const distance = styleLayer.type === 'fill' ? getCornerDistance?.(styleLayer) : 0;
    hasCorners ||= Boolean(distance);
    if (zooms && !isDrawnAtFilterZooms(styleLayer, zooms)) {
      if (styleLayer.type === 'fill') {
        laterFills.push(styleLayer);
      }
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
      if (filters.getFilter(styleLayer) !== undefined) {
        // The contents that the filter cache compares, which a worker can always receive.
        group.filter = JSON.parse(snapshot);
        // The key checks the state only for a filter that reads it (see `getTileFilterKey`).
        const globalState = snapshot.includes('"global-state"')
          ? getBoundGlobalState(styleLayer.filter)
          : undefined;
        if (globalState) {
          group.globalState = JSON.parse(JSON.stringify(globalState));
        }
      }
      groups.set(key, group);
    }
    if (styleLayer.type === 'fill') {
      addFill(group, distance);
    }
  }
  for (const styleLayer of hasCorners ? laterFills : []) {
    const key = getTileFilterKey(styleLayer, filters.getSnapshot(styleLayer));
    const group = key === undefined ? undefined : groups.get(key);
    const distance = getCornerDistance!(styleLayer);
    if (group && (distance || group.cornerDistances)) {
      addFill(group, distance);
    }
  }
  return [...groups.values()];
}

/** Adds the polygons that a fill draws to its group: those with arcs of `distance`, or sharp ones. */
function addFill(group: TileTaskFilterGroup, distance?: number): void {
  if (!distance) {
    group.fill = true;
  } else if (!group.cornerDistances?.includes(distance)) {
    group.cornerDistances = [...(group.cornerDistances ?? []), distance];
  }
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
 * zoom of the view when the tile was requested (`viewZoom`), the filter zoom of that view, the two
 * before it and the three after it: during a fast zoom, a tile also draws in the place of tiles that
 * have not loaded. Without it, the tile's zoom and the next two. At other zooms the filters run on the
 * main thread.
 *
 * A tile of the source's last zoom (`isLastZoom`) stays for all higher zooms, and its
 * detailed style layers select many more features. So that they do not delay its first draw, only
 * the next zoom is in the list, and the worker runs the others later (see
 * `TileFeatures.prepareForZoom`).
 */
export function getTileFilterZooms(z: number, viewZoom?: number, isLastZoom = false): number[] {
  if (viewZoom !== undefined && Number.isFinite(viewZoom)) {
    const zoom = getFilterZoom(viewZoom);
    const minZoom = Math.max(0, zoom - 2);
    const maxZoom = zoom + (isLastZoom ? 1 : 3);
    return Array.from({length: maxZoom - minZoom + 1}, (_, index) => minZoom + index);
  }
  return [z, z + 1, z + 2];
}

/** The priority of a worker task for a later zoom: larger than the distance of any tile. */
const PREPARE_PRIORITY = Number.MAX_VALUE;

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

/** The filter group that selects all features of a tile. */
const ALL_FEATURES: TileTaskFilterGroup = {key: '', fill: false};

/**
 * All features of a vector tile from its bytes, as `decodeTileFeatures` gives them. The tile worker
 * decodes the tile (see `TileTask`), and the main thread makes the features from its columns. Where
 * the worker cannot decode the tile (see `loadTileWithTask`), the tile is decoded here. Rejects
 * when `signal` cancels the tile.
 */
async function loadTileFeatures(
  bytes: ArrayBuffer,
  mvt: TileDecodeOptions,
  signal?: AbortSignal
): Promise<any[]> {
  const pool = bytes.byteLength > 0 && canSendToWorker(mvt) ? getTileTaskPool() : null;
  // The main thread keeps the bytes; the worker gets a copy.
  const result = await pool?.run(
    () => ({bytes: bytes.slice(0), mvt, groups: [ALL_FEATURES], zooms: []}),
    signal
  );
  signal?.throwIfAborted();
  const features =
    result && !('error' in result)
      ? new TileFeatures(bytes, mvt, result).getSelection(ALL_FEATURES.key, 0)
      : null;
  return features ?? decodeTileFeatures(bytes, mvt);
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
  getStyleLayers: () => readonly BasemapStyleLayer[],
  signal?: AbortSignal,
  getPriority?: () => number,
  {
    viewZoom,
    sourceMaxZoom,
    source
  }: {viewZoom?: number; sourceMaxZoom?: number; source?: BasemapSource} = {}
): Promise<TileFeatures | any[] | null> {
  const mvt = (data.options.mvt || {}) as TileDecodeOptions;
  const pool = data.bytes.byteLength > 0 && canSendToWorker(mvt) ? getTileTaskPool() : null;
  if (pool) {
    const z = mvt.tileIndex?.z ?? 0;
    const isLastZoom = sourceMaxZoom === undefined || z >= sourceMaxZoom;
    const zooms = getTileFilterZooms(z, viewZoom, isLastZoom);
    // The distance of the arcs at one zoom: that of the view, which draws the tile first.
    const getCornerDistance = (zoom: number) =>
      source && ((layer: BasemapStyleLayer) => getFillCornerDistance(layer, z, zoom, source));
    const groups = getTileTaskGroups(getStyleLayers(), zooms, getCornerDistance(viewZoom ?? z));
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
      const loadZooms: TileZoomLoader = async (nextZooms, skippedKeys, prepareSignal) => {
        const nextGroups = getTileTaskGroups(
          getStyleLayers(),
          nextZooms,
          getCornerDistance(nextZooms[0])
        ).filter(group => !skippedKeys.has(group.key));
        const nextResult =
          nextGroups.length > 0
            ? await getTileTaskPool()?.run(
                () => ({bytes: data.bytes.slice(0), mvt, groups: nextGroups, zooms: nextZooms}),
                prepareSignal,
                // After the tiles that have nothing to draw yet.
                () => PREPARE_PRIORITY
              )
            : null;
        return nextResult && !('error' in nextResult) ? nextResult : null;
      };
      return new TileFeatures(data.bytes, mvt, result, {
        loadZooms: isLastZoom ? loadZooms : null,
        maxZoom: zooms[zooms.length - 1]
      });
    }
  }
  // A tile that the decoder cannot read fails here.
  return decodeTileFeatures(data.bytes, mvt);
}
