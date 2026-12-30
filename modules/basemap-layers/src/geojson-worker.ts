// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The worker that indexes GeoJSON sources and cuts their tiles, as MapLibre GL JS's
 * `GeoJSONWorkerSource` does, so that a large source does not hold the main thread. See
 * `geojson-source.ts` for the other end of each message.
 */

import type {GeoJSONVTOptions} from '@maplibre/geojson-vt';
import type {ClusterOperators} from './geojson-cluster';
import {createGeoJsonResourceState, runGeoJsonResource} from './geojson-resource';
import type {cutTile} from './geojson-tiler';
import {installGeoJsonTaskHandler} from './geojson-task-handler';

/** A message from the main thread. Messages of one source arrive in the order they are sent. */
export type GeoJsonWorkerRequest =
  /**
   * Features of a FeatureCollection, sent in batches before its `index` message. For a source with
   * `clusterProperties`, `clusterValues` has the values that each feature gives to its clusters.
   */
  | {
      type: 'features';
      source: number;
      features: unknown[];
      clusterValues?: Record<string, unknown>[];
    }
  /**
   * Builds a source's index from `data`, or from the features sent before it, without what lies
   * past the edges of the Web Mercator world with `clipToMercatorRange` (see `createTileIndex`).
   * `clusterOperators` reduce the `clusterValues` of the features to the properties of clusters.
   */
  | {
      type: 'index';
      source: number;
      data?: unknown;
      options: GeoJSONVTOptions;
      clipToMercatorRange?: boolean;
      clusterOperators?: ClusterOperators;
    }
  | {type: 'tile'; source: number; request: number; z: number; x: number; y: number}
  | {type: 'remove'; source: number};

/** The answer to a `tile` request: the encoded tile, or why the source cannot be tiled. */
export type GeoJsonWorkerResponse = {request: number} & (
  | {tile: ReturnType<typeof cutTile>}
  | {error: string}
);

/** The sources of the messages without a task. */
const state = createGeoJsonResourceState();

const scope = globalThis as unknown as {
  addEventListener: (type: 'message', listener: (event: MessageEvent<unknown>) => void) => void;
  postMessage: (message: GeoJsonWorkerResponse, transfer: Transferable[]) => void;
};

let taskInstalled = false;
let taskReady: Promise<void> | undefined;
const pendingTaskMessages: unknown[] = [];

scope.addEventListener('message', event => {
  const {data} = event;
  if (data && typeof data === 'object' && 'source' in data && data.source === 'loaders.gl') {
    if (!taskInstalled) {
      event.stopImmediatePropagation();
      pendingTaskMessages.push(data);
      taskReady ??= installGeoJsonTaskHandler().then(() => {
        taskInstalled = true;
        for (const data of pendingTaskMessages.splice(0)) globalThis.dispatchEvent(new MessageEvent('message', {data}));
      });
    }
    return;
  }
  const message = data as GeoJsonWorkerRequest;
  if (message.type !== 'tile') {
    runGeoJsonResource(state, message);
    return;
  }
  const {request} = message;
  try {
    const tile = runGeoJsonResource(state, message) as ReturnType<typeof cutTile>;
    scope.postMessage({request, tile}, [tile.positions.buffer, tile.lengths.buffer]);
  } catch (error) {
    scope.postMessage({request, error: error instanceof Error ? error.message : String(error)}, []);
  }
});
