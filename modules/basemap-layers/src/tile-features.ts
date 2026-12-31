// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {setTaskCorners} from './fill-corners';
import {getFeatureFillPolygons, setFillTriangles} from './fill-triangles';
import {
  decodeTileFeatures,
  GEOMETRY_DEPTHS,
  GEOMETRY_TYPES,
  type TileDecodeOptions
} from './tile-decode';
import {getFilterZoom} from './style-accessor';
import type {TileTaskResult, TileTaskSelection} from './tile-task';

export type TileTaskOutput = Exclude<TileTaskResult, {error: string}>;

/**
 * Runs the style filters of a tile in the worker at more integer zooms, but not those whose keys are
 * in `skippedKeys`. Null when there is no filter to run, when the worker cannot run them, or when
 * `signal` cancelled the task.
 */
export type TileZoomLoader = (
  zooms: number[],
  skippedKeys: ReadonlySet<string>,
  signal: AbortSignal
) => Promise<TileTaskOutput | null>;

/** One worker result of a tile. */
type TilePart = {
  result: TileTaskOutput;
  /** The GeoJSON feature made for each feature of the worker's columns, by its column index. */
  objects: unknown[];
};

/** How many zooms after that of the view `prepareForZoom` asks the worker for. */
const PREPARED_ZOOM_COUNT = 2;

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
  private readonly parts: TilePart[] = [];
  private readonly selections = new Map<string, {part: TilePart; selection: TileTaskSelection}[]>();
  private all: any[] | null = null;
  private readonly loadZooms: TileZoomLoader | null;
  /** The highest integer zoom at which the worker ran the filters, or was asked to. */
  private maxZoom: number;
  /** Cancels the worker tasks of `prepareForZoom` when `getAll()` makes them unnecessary. */
  private preparation: AbortController | null = null;

  /** With `loadZooms`, the worker ran the filters up to `maxZoom` (see `prepareForZoom`). */
  constructor(
    bytes: ArrayBuffer,
    mvt: TileDecodeOptions,
    result: TileTaskOutput,
    {loadZooms = null, maxZoom = Infinity}: {loadZooms?: TileZoomLoader | null; maxZoom?: number} = {}
  ) {
    this.bytes = bytes;
    this.mvt = mvt;
    this.featureCount = result.count;
    this.loadZooms = loadZooms;
    this.maxZoom = maxZoom;
    this.addPart(result);
  }

  /**
   * Prepares the tile for a zoom in. When the view reaches the last integer zoom at which the
   * worker ran the filters, the worker runs those of the next zooms, before the view gets there.
   * If the view arrives first, `getAll()` decodes the tile on the main thread, as for any other
   * filter that the worker did not run.
   */
  prepareForZoom(zoom: number): void {
    if (!this.loadZooms || this.all || !(zoom >= this.maxZoom)) {
      return;
    }
    const zooms: number[] = [];
    const lastZoom = getFilterZoom(zoom) + PREPARED_ZOOM_COUNT;
    while (this.maxZoom < lastZoom) {
      zooms.push(++this.maxZoom);
    }
    // A selection of a filter that does not read the zoom is the same at all zooms.
    const skippedKeys = new Set<string>();
    for (const [key, [{selection}]] of this.selections) {
      if (!selection.zooms) {
        skippedKeys.add(key);
      }
    }
    this.preparation ??= new AbortController();
    void this.loadZooms(zooms, skippedKeys, this.preparation.signal).then(result => {
      if (result && !this.all && result.count === this.featureCount) {
        this.addPart(result);
      }
    });
  }

  private addPart(result: TileTaskOutput): void {
    const part = {result, objects: new Array(result.features.indices.length)};
    this.parts.push(part);
    for (const selection of result.selections) {
      const selections = this.selections.get(selection.key);
      if (selections) {
        selections.push({part, selection});
      } else {
        this.selections.set(selection.key, [{part, selection}]);
      }
    }
  }

  /**
   * The features that the filter group `key` selects (see `getTileFilterKey`), in tile order, at
   * the integer `zoom` for a filter that reads it. Null when the worker did not run that filter, or
   * not at that zoom: then filter `getAll()`.
   */
  getSelection(key: string, zoom: number): any[] | null {
    for (const {part, selection} of this.selections.get(key) ?? []) {
      const indices = selection.selections[selection.zooms ? selection.zooms.indexOf(zoom) : 0];
      if (indices) {
        const features = new Array(indices.length);
        for (let i = 0; i < indices.length; i++) {
          features[i] = this.getFeature(part, indices[i]);
        }
        return features;
      }
    }
    return null;
  }

  /**
   * All features of the tile, as the MVT decoder gives them, decoded from the kept bytes on the
   * main thread at the first call. A feature made before keeps its object.
   */
  getAll(): any[] {
    if (!this.all) {
      this.preparation?.abort();
      const all = decodeTileFeatures(this.bytes, this.mvt);
      if (all.length === this.featureCount) {
        for (const {result, objects} of this.parts) {
          const {indices} = result.features;
          for (let local = 0; local < indices.length; local++) {
            if (objects[local]) {
              all[indices[local]] = objects[local];
            }
          }
        }
        for (const part of this.parts) {
          const {indices} = part.result.features;
          for (let local = 0; local < indices.length; local++) {
            if (!part.objects[local]) {
              this.adopt(part, local, all[indices[local]]);
            }
          }
        }
      }
      this.all = all;
    }
    return this.all;
  }

  /** The feature of column `local` of a part, made from the columns at the first call. */
  private getFeature(part: TilePart, local: number): unknown {
    let feature = part.objects[local];
    if (!feature) {
      const index = part.result.features.indices[local];
      feature = this.all
        ? this.all[index]
        : (this.findFeature(part, index) ?? this.makeFeature(part, local));
      this.adopt(part, local, feature);
    }
    return feature;
  }

  /** The object that another part made for feature `index` of the tile. */
  private findFeature(part: TilePart, index: number): unknown {
    for (const {result, objects} of this.parts) {
      if (objects !== part.objects) {
        const local = findIndex(result.features.indices, index);
        if (local >= 0 && objects[local]) {
          return objects[local];
        }
      }
    }
    return undefined;
  }

  /** Keeps `feature` as the object of column `local` of a part, with the worker's fill triangles and arcs. */
  private adopt(part: TilePart, local: number, feature: unknown): void {
    part.objects[local] = feature;
    const {fills, corners} = part.result;
    for (const taskCorners of corners ?? []) {
      setTaskCorners(feature as object, taskCorners, local);
    }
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
  private makeFeature({result}: TilePart, local: number): unknown {
    const columns = result.features;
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
      feature.sourceLayer = result.layerNames[columns.layers[local]];
    }
    return feature;
  }
}

/** The position of `value` in ascending `values`, or -1. */
function findIndex(values: Uint32Array, value: number): number {
  let low = 0;
  let high = values.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (values[middle] === value) {
      return middle;
    }
    if (values[middle] < value) {
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return -1;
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
