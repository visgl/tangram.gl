// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getFeatureFillPolygons, setFillTriangles} from './fill-triangles';
import {
  decodeTileFeatures,
  GEOMETRY_DEPTHS,
  GEOMETRY_TYPES,
  type TileDecodeOptions
} from './tile-decode';
import type {TileTaskResult, TileTaskSelection} from './tile-task';

type TileTaskOutput = Exclude<TileTaskResult, {error: string}>;

/**
 * The content of a vector tile that the tile worker decoded and filtered (see `TileTask`). The
 * main thread keeps the tile's bytes and the worker's columns of the features that a style filter
 * selects. It makes a GeoJSON feature, as the MVT decoder makes it, only when a style layer draws
 * it, and each feature once, so that a feature keeps one object for picking, highlight and feature
 * state. It decodes all features of the tile from the bytes only when a reader needs them: a query,
 * a filter that the worker did not run, or a view that draws the tile in longitude/latitude.
 *
 * It is the tile's `content` only when the app reads no tile content (see `BasemapLayer`'s
 * `onTileLoad` and `onViewportLoad`): a tile with these callbacks has an array of features, as
 * before.
 */
export class TileFeatures {
  /** The count of decoded features in the tile. */
  readonly featureCount: number;
  private readonly bytes: ArrayBuffer;
  private readonly mvt: TileDecodeOptions;
  private readonly result: TileTaskOutput;
  private readonly selections = new Map<string, TileTaskSelection>();
  /** The GeoJSON feature made for each feature of the worker's columns, by its column index. */
  private readonly objects: unknown[];
  private all: any[] | null = null;

  constructor(bytes: ArrayBuffer, mvt: TileDecodeOptions, result: TileTaskOutput) {
    this.bytes = bytes;
    this.mvt = mvt;
    this.result = result;
    this.featureCount = result.count;
    this.objects = new Array(result.features.indices.length);
    for (const selection of result.selections) {
      this.selections.set(selection.key, selection);
    }
  }

  /**
   * The features that the filter group `key` selects (see `getTileFilterKey`), in tile order, at
   * the integer `zoom` for a filter that reads it. Null when the worker did not run that filter, or
   * not at that zoom: then filter `getAll()`.
   */
  getSelection(key: string, zoom: number): any[] | null {
    const selection = this.selections.get(key);
    if (!selection) {
      return null;
    }
    let indices = selection.selections[0];
    if (selection.zooms) {
      const index = selection.zooms.indexOf(zoom);
      if (index < 0) {
        return null;
      }
      indices = selection.selections[index];
    }
    const features = new Array(indices.length);
    for (let i = 0; i < indices.length; i++) {
      features[i] = this.getFeature(indices[i]);
    }
    return features;
  }

  /**
   * All features of the tile, as the MVT decoder gives them, decoded from the kept bytes on the
   * main thread at the first call. A feature made before keeps its object.
   */
  getAll(): any[] {
    if (!this.all) {
      const all = decodeTileFeatures(this.bytes, this.mvt);
      const {indices} = this.result.features;
      if (all.length === this.featureCount) {
        for (let local = 0; local < indices.length; local++) {
          if (this.objects[local]) {
            all[indices[local]] = this.objects[local];
          } else {
            this.adopt(local, all[indices[local]]);
          }
        }
      }
      this.all = all;
    }
    return this.all;
  }

  /** The feature of column `local`, made from the columns at the first call. */
  private getFeature(local: number): unknown {
    let feature = this.objects[local];
    if (!feature) {
      feature = this.all ? this.all[this.result.features.indices[local]] : this.makeFeature(local);
      this.adopt(local, feature);
    }
    return feature;
  }

  /** Keeps `feature` as the object of column `local`, with the worker's fill triangles. */
  private adopt(local: number, feature: unknown): void {
    this.objects[local] = feature;
    const {fills} = this.result;
    if (fills) {
      const start = fills.fillPolygonStarts[local];
      const end = fills.fillPolygonStarts[local + 1];
      if (end > start) {
        const polygons = getFeatureFillPolygons(feature);
        if (polygons.length === end - start) {
          setFillTriangles(polygons, fills.triangles, start);
        }
      }
    }
  }

  /** A GeoJSON feature from the columns, as the MVT decoder makes it. */
  private makeFeature(local: number): unknown {
    const columns = this.result.features;
    const type = columns.geometryTypes[local];
    let lengthIndex = columns.lengthStarts[local];
    let position = columns.positionStarts[local];
    const {lengths, positions} = columns;
    const read = (depth: number): unknown => {
      if (depth === 0) {
        const point = [positions[position], positions[position + 1]];
        position += 2;
        return point;
      }
      const length = lengths[lengthIndex++];
      const children = new Array(length);
      for (let i = 0; i < length; i++) {
        children[i] = read(depth - 1);
      }
      return children;
    };
    const coordinates = read(GEOMETRY_DEPTHS[type]);
    const properties: Record<string, unknown> = {};
    const {keys, values} = columns;
    const pairs = columns.properties;
    for (let i = columns.propertyStarts[local] * 2; i < columns.propertyStarts[local + 1] * 2; i += 2) {
      const key = keys[pairs[i]];
      if (key === '__proto__') {
        // An own property, as the MVT decoder sets it, not the prototype.
        Object.defineProperty(properties, key, {
          value: values[pairs[i + 1]],
          enumerable: true,
          configurable: true,
          writable: true
        });
      } else {
        properties[key] = values[pairs[i + 1]];
      }
    }
    const feature: Record<string, unknown> = {
      type: 'Feature',
      geometry: {type: GEOMETRY_TYPES[type], coordinates},
      properties
    };
    if (columns.hasIds[local]) {
      feature.id = columns.ids[local];
    }
    if (this.mvt.sourceLayer) {
      feature.sourceLayer = this.result.layerNames[columns.layers[local]];
    }
    return feature;
  }
}

/** Whether a tile's content is a `TileFeatures`. */
export function isTileFeatures(content: unknown): content is TileFeatures {
  return content instanceof TileFeatures;
}

/** All features of a vector tile's content: its array, or all features of a `TileFeatures`. */
export function getAllTileFeatures(content: unknown): any[] | null {
  if (Array.isArray(content)) {
    return content;
  }
  return isTileFeatures(content) ? content.getAll() : null;
}
