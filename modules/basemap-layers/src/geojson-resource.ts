// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {GeoJSONVT, GeoJSONVTOptions} from '@maplibre/geojson-vt';
import type {GeoJsonWorkerRequest} from './geojson-worker';
import {getClusterFunctions, type ClusterOperators, type ClusterValues} from './geojson-cluster';
import {createTileIndex, cutTile} from './geojson-tiler';

/** Worker-owned source indexes and not-yet-indexed feature batches. */
export type GeoJsonResourceState = {
  /** Feature batches received before indexing. */
  pendingFeatures: Map<number, unknown[]>;
  /** The values that these features give to their clusters, for `clusterProperties`. */
  pendingClusterValues: Map<number, ClusterValues>;
  /** Successfully constructed indexes or their construction errors. */
  indexes: Map<number, GeoJSONVT | Error>;
};

/** Create the state held exclusively by one GeoJSON resource worker. */
export function createGeoJsonResourceState(): GeoJsonResourceState {
  return {pendingFeatures: new Map(), pendingClusterValues: new Map(), indexes: new Map()};
}

/** The options of an index whose clusters get the properties that `operators` reduce. */
function getClusterIndexOptions(
  options: GeoJSONVTOptions,
  values: ClusterValues,
  operators: ClusterOperators
): GeoJSONVTOptions {
  return {
    ...options,
    clusterOptions: {...options.clusterOptions, ...getClusterFunctions(values, operators)}
  };
}

/**
 * Apply an ordered source operation. A tile request returns its tile, and an index request the
 * number of features dropped or cut at the edges of the Web Mercator world (see
 * `clipFeaturesToMercatorRange`).
 */
export function runGeoJsonResource(state: GeoJsonResourceState, message: GeoJsonWorkerRequest): ReturnType<typeof cutTile> | number | null {
  switch (message.type) {
    case 'features': {
      const features = state.pendingFeatures.get(message.source);
      if (features) for (const feature of message.features) features.push(feature);
      else state.pendingFeatures.set(message.source, message.features);
      const {clusterValues} = message;
      if (clusterValues) {
        const values: ClusterValues = state.pendingClusterValues.get(message.source) ?? new Map();
        state.pendingClusterValues.set(message.source, values);
        message.features.forEach((feature, i) => {
          values.set((feature as {properties?: unknown} | null)?.properties, clusterValues[i]);
        });
      }
      return null;
    }
    case 'index': {
      const data = message.data ?? {type: 'FeatureCollection', features: state.pendingFeatures.get(message.source) || []};
      state.pendingFeatures.delete(message.source);
      const clusterValues: ClusterValues = state.pendingClusterValues.get(message.source) ?? new Map();
      state.pendingClusterValues.delete(message.source);
      const options = message.clusterOperators
        ? getClusterIndexOptions(message.options, clusterValues, message.clusterOperators)
        : message.options;
      try {
        const {index, outside} = createTileIndex(data, options, message.clipToMercatorRange);
        // The index keeps its options, and it needs the values only while it makes the clusters.
        clusterValues.clear();
        state.indexes.set(message.source, index);
        return outside;
      } catch (error) {
        state.indexes.set(message.source, error instanceof Error ? error : new Error(String(error)));
        return 0;
      }
    }
    case 'tile': {
      const index = state.indexes.get(message.source);
      if (!index) throw new Error('GeoJSON source has no index');
      if (index instanceof Error) throw index;
      return cutTile(index, message.z, message.x, message.y);
    }
    case 'remove':
      state.pendingFeatures.delete(message.source);
      state.pendingClusterValues.delete(message.source);
      state.indexes.delete(message.source);
      return null;
  }
}
