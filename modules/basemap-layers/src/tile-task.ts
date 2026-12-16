// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {
  flattenFillPolygons,
  getFeatureFillPolygons,
  triangulateFillPolygons,
  type FillTriangles
} from './fill-triangles';
import {bindStyleGlobalState} from './style-expression';
import {
  decodeTileFeatures,
  GEOMETRY_DEPTHS,
  GEOMETRY_TYPES,
  type TileDecodeOptions
} from './tile-decode';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {TileFilters} from './tile-filter';
import {readTaskTile, type TaskTile, TaskTileReadError} from './tile-task-decode';

/**
 * The features that a group of style layers selects: those with the same source layer, filter and
 * global state (see `getTileFilterKey`) select the same features.
 */
export type TileTaskFilterGroup = {
  /** The key of the group (see `getTileFilterKey`). */
  key: string;
  sourceLayer?: string;
  filter?: unknown;
  /** The global state that the filter reads (see `bindStyleGlobalState`). */
  globalState?: Record<string, unknown>;
  /** Whether a flat `fill` style layer is in the group: its polygons are triangulated. */
  fill: boolean;
};

/** One tile for the worker: its bytes, how to decode them, and the style filters to run. */
export type TileTaskInput = {
  /** The bytes of the tile, a copy of those the main thread keeps (see `TileFeatures`). */
  bytes: ArrayBuffer;
  mvt: TileDecodeOptions;
  groups: TileTaskFilterGroup[];
  /** The integer zooms at which a filter that reads `["zoom"]` is evaluated. */
  zooms: number[];
};

/**
 * The features that a style filter selects, in columns: only those features, in tile order. Feature
 * `i` of these columns is feature `indices[i]` of the tile. The main thread makes a GeoJSON feature
 * from them only when a style layer draws it (see `TileFeatures`).
 */
export type TileTaskFeatures = {
  /** The index of each feature in the decoded tile. */
  indices: Uint32Array;
  /** The index of each feature's source layer name in `TileTaskResult.layerNames`. */
  layers: Uint16Array;
  /** The geometry type of each feature (see `GEOMETRY_TYPES`). */
  geometryTypes: Uint8Array;
  /** Each feature's lengths are `lengths[lengthStarts[i]]` to `lengths[lengthStarts[i + 1]]`. */
  lengthStarts: Uint32Array;
  /** The length of each nested array of the geometries, depth first. */
  lengths: Uint32Array;
  /** Each feature's positions are `positions[positionStarts[i]]` to `positionStarts[i + 1]`. */
  positionStarts: Uint32Array;
  /** The x and y of each position, in tile-local coordinates. */
  positions: Float64Array;
  /** Whether each feature has an id. */
  hasIds: Uint8Array;
  ids: Float64Array;
  /** Each feature's properties are pairs `propertyStarts[i]` to `propertyStarts[i + 1]`. */
  propertyStarts: Uint32Array;
  /** The key index and the value index of each property, in order. */
  properties: Uint32Array;
  keys: string[];
  values: unknown[];
};

/** The features that each filter group selects, as indices into `TileTaskFeatures`. */
export type TileTaskSelection = {
  key: string;
  /** For a filter that reads the zoom, a selection per zoom of `TileTaskInput.zooms`. */
  zooms: number[] | null;
  selections: Uint32Array[];
};

/** What the worker returns for a tile, or why it could not. */
export type TileTaskResult =
  | {
      /** The count of decoded features, in the order that the MVT decoder gives them. */
      count: number;
      layerNames: string[];
      features: TileTaskFeatures;
      selections: TileTaskSelection[];
      /**
       * The triangles of the polygons of the features that a `fill` group selects, and for each
       * feature of `features` its polygons: `fillPolygonStarts[i]` to `fillPolygonStarts[i + 1]`.
       */
      fills: {triangles: FillTriangles; fillPolygonStarts: Uint32Array} | null;
    }
  | {error: string};

/** A growable typed array. */
class List<ArrayT extends Uint32Array | Float64Array> {
  values: ArrayT;
  length = 0;

  constructor(private readonly Type: new (length: number) => ArrayT) {
    this.values = new Type(256);
  }

  push(value: number): void {
    if (this.length === this.values.length) {
      const values = new this.Type(this.values.length * 2);
      values.set(this.values);
      this.values = values;
    }
    this.values[this.length++] = value;
  }

  toArray(): ArrayT {
    return this.values.slice(0, this.length) as ArrayT;
  }
}

/** Writes the positions and the lengths of a geometry's nested arrays, depth first. */
function writeCoordinates(
  coordinates: any,
  depth: number,
  lengths: List<Uint32Array>,
  positions: List<Float64Array>
): void {
  if (depth === 0) {
    if (
      !Array.isArray(coordinates) ||
      coordinates.length !== 2 ||
      typeof coordinates[0] !== 'number' ||
      typeof coordinates[1] !== 'number'
    ) {
      throw new Error('A tile feature has a position that is not two numbers');
    }
    positions.push(coordinates[0]);
    positions.push(coordinates[1]);
    return;
  }
  if (!Array.isArray(coordinates)) {
    throw new Error('A tile feature has geometry that is not nested arrays');
  }
  lengths.push(coordinates.length);
  for (const child of coordinates) {
    writeCoordinates(child, depth - 1, lengths, positions);
  }
}

/** The fields of a feature that the MVT decoder makes (see `TileFeatures.getFeature`). */
const FEATURE_KEYS = new Set(['type', 'geometry', 'properties', 'id', 'sourceLayer']);

/** The values of a table, each once: `-0` and `0` are different values. */
class ValueTable {
  readonly values: unknown[] = [];
  private readonly indices = new Map<unknown, number>();
  private negativeZero = -1;

  get(value: unknown): number {
    if (Object.is(value, -0)) {
      if (this.negativeZero < 0) {
        this.negativeZero = this.values.push(value) - 1;
      }
      return this.negativeZero;
    }
    let index = this.indices.get(value);
    if (index === undefined) {
      index = this.values.push(value) - 1;
      this.indices.set(value, index);
    }
    return index;
  }
}

/**
 * Writes the features at `indices` of `features` in columns (see `TileTaskFeatures`), with the
 * geometry `geometries[i]` of feature `indices[i]`. With `checkFields`, the features are those of
 * the MVT decoder, and a feature with another field fails the task.
 */
function writeFeatures(
  features: any[],
  indices: Uint32Array,
  geometries: readonly any[],
  layerNames: ValueTable,
  layerProperty: string | number | null | undefined,
  checkFields: boolean
): TileTaskFeatures {
  const count = indices.length;
  const layers = new Uint16Array(count);
  const geometryTypes = new Uint8Array(count);
  const lengthStarts = new Uint32Array(count + 1);
  const positionStarts = new Uint32Array(count + 1);
  const hasIds = new Uint8Array(count);
  const ids = new Float64Array(count);
  const propertyStarts = new Uint32Array(count + 1);
  const lengths = new List(Uint32Array);
  const positions = new List(Float64Array);
  const properties = new List(Uint32Array);
  const keys = new ValueTable();
  const values = new ValueTable();
  for (let i = 0; i < count; i++) {
    const feature = features[indices[i]];
    if (checkFields) {
      for (const key in feature) {
        if (!FEATURE_KEYS.has(key)) {
          throw new Error(`A tile feature has the field ${key}`);
        }
      }
    }
    const geometry = geometries[i];
    const type = GEOMETRY_TYPES.indexOf(geometry?.type);
    if (type < 0) {
      throw new Error(`A tile feature has the geometry type ${geometry?.type}`);
    }
    geometryTypes[i] = type;
    writeCoordinates(geometry.coordinates, GEOMETRY_DEPTHS[type], lengths, positions);
    lengthStarts[i + 1] = lengths.length;
    positionStarts[i + 1] = positions.length;
    if (feature.id !== undefined) {
      if (typeof feature.id !== 'number') {
        throw new Error('A tile feature has an id that is not a number');
      }
      hasIds[i] = 1;
      ids[i] = feature.id;
    }
    const featureProperties = feature.properties || {};
    for (const key of Object.keys(featureProperties)) {
      properties.push(keys.get(key));
      properties.push(values.get(featureProperties[key]));
    }
    propertyStarts[i + 1] = properties.length / 2;
    // The decoder names the source layer in `sourceLayer`, or in the `layerProperty` property.
    layers[i] = layerNames.get(
      feature.sourceLayer ??
        (layerProperty === null || layerProperty === undefined
          ? undefined
          : featureProperties[layerProperty])
    );
  }
  return {
    indices,
    layers,
    geometryTypes,
    lengthStarts,
    lengths: lengths.toArray(),
    positionStarts,
    positions: positions.toArray(),
    hasIds,
    ids,
    propertyStarts,
    properties: properties.toArray(),
    keys: keys.values as string[],
    values: values.values
  };
}

/** A filter group as the filters of a worker run it, kept for the next tiles. */
type GroupFilter = {styleLayer: BasemapStyleLayer; readsZoom: boolean};

/**
 * The most filter groups that a worker keeps (see `getGroupFilter`). A style has some hundred; a
 * new style adds its own. When the count is past it, the worker starts again with an empty cache.
 */
const MAX_GROUP_FILTERS = 2000;

/**
 * The filters of the groups, by group key, and the filters that run them, for all tiles of this
 * worker. A group's filter arrives as a new array with each tile; the compiled filters are kept by
 * filter array (see `compileStyleFilterEvaluator`), so the worker keeps the first array of a key.
 */
let groupFilters = new Map<string, GroupFilter>();
let workerFilters = new TileFilters();

function getGroupFilter(group: TileTaskFilterGroup): GroupFilter {
  let groupFilter = groupFilters.get(group.key);
  if (!groupFilter) {
    if (groupFilters.size >= MAX_GROUP_FILTERS) {
      groupFilters = new Map();
      workerFilters = new TileFilters();
    }
    const filter = group.filter;
    if (group.globalState && filter && typeof filter === 'object') {
      bindStyleGlobalState(filter, group.globalState);
    }
    groupFilter = {
      styleLayer: {id: group.key, type: 'line', 'source-layer': group.sourceLayer, filter} as BasemapStyleLayer,
      readsZoom: filter !== undefined && JSON.stringify(filter).includes('["zoom"]')
    };
    groupFilters.set(group.key, groupFilter);
  }
  return groupFilter;
}

/**
 * The features of the tile for the filters, and the geometry of each one on demand: from
 * `readTaskTile`, which decodes the geometry only of the selected features, or from the MVT
 * decoder for a tile that `readTaskTile` does not read.
 */
function readTile(bytes: ArrayBuffer, mvt: TileDecodeOptions): TaskTile & {decoded: boolean} {
  let tile: TaskTile | null = null;
  try {
    tile = readTaskTile(bytes, mvt);
  } catch {
    // The decoder reads the tile below, or reports why it cannot.
  }
  if (tile) {
    const {features, getGeometry} = tile;
    return {
      features,
      getGeometry: index => {
        try {
          return getGeometry(index);
        } catch (error) {
          throw error instanceof TaskTileReadError ? error : new TaskTileReadError(String(error));
        }
      },
      decoded: false
    };
  }
  const features = decodeTileFeatures(bytes, mvt);
  return {features, getGeometry: index => features[index].geometry, decoded: true};
}

/**
 * Decodes a vector tile, runs the filter of each group on its features, and triangulates the
 * polygons of the features that the `fill` groups select. Runs in the tile worker (see
 * `TileTask`), or in tests. The filters run with the same code as on the main thread (see
 * `TileFilterPass`), so they select the same features. The geometry is decoded only for the
 * selected features (see `readTaskTile`).
 */
export function processTileTask(input: TileTaskInput): TileTaskResult {
  try {
    return processTile(input, readTile(input.bytes, input.mvt));
  } catch (error) {
    if (!(error instanceof TaskTileReadError)) {
      throw error;
    }
    // A selected feature has geometry that `readTaskTile` does not read as the decoder does.
    const features = decodeTileFeatures(input.bytes, input.mvt);
    return processTile(input, {
      features,
      getGeometry: index => features[index].geometry,
      decoded: true
    });
  }
}

function processTile(
  {mvt, groups, zooms}: TileTaskInput,
  {features, getGeometry, decoded}: TaskTile & {decoded: boolean}
): TileTaskResult {
  const groupFilterList = groups.map(getGroupFilter);
  const pass = workerFilters.forTile(features);
  const featureIndices = new Map<unknown, number>();
  features.forEach((feature, index) => featureIndices.set(feature, index));

  // The features that each group selects, by their index in the tile.
  const groupSelections = groups.map((group, groupIndex) => {
    const {styleLayer, readsZoom} = groupFilterList[groupIndex];
    const groupZooms = readsZoom ? zooms : [mvt.tileIndex?.z ?? 0];
    return {
      group,
      zooms: readsZoom ? zooms : null,
      selections: groupZooms.map(zoom =>
        pass.filter(styleLayer, zoom).map(feature => featureIndices.get(feature)!)
      )
    };
  });

  // The features that some group selects, in tile order.
  const isSelected = new Uint8Array(features.length);
  const isFilled = new Uint8Array(features.length);
  for (const {group, selections} of groupSelections) {
    for (const selection of selections) {
      for (const index of selection) {
        isSelected[index] = 1;
        if (group.fill) {
          isFilled[index] = 1;
        }
      }
    }
  }
  const selected: number[] = [];
  const localIndices = new Uint32Array(features.length);
  isSelected.forEach((value, index) => {
    if (value) {
      localIndices[index] = selected.length;
      selected.push(index);
    }
  });

  const layerNames = new ValueTable();
  const indices = Uint32Array.from(selected);
  const geometries = selected.map(getGeometry);
  const columns = writeFeatures(features, indices, geometries, layerNames, mvt.layerProperty, decoded);

  let fills: {triangles: FillTriangles; fillPolygonStarts: Uint32Array} | null = null;
  const polygons: number[][][][] = [];
  const fillPolygonStarts = new Uint32Array(selected.length + 1);
  selected.forEach((index, local) => {
    if (isFilled[index]) {
      polygons.push(...getFeatureFillPolygons({geometry: geometries[local]}));
    }
    fillPolygonStarts[local + 1] = polygons.length;
  });
  if (polygons.length > 0) {
    fills = {triangles: triangulateFillPolygons(flattenFillPolygons(polygons)), fillPolygonStarts};
  }

  return {
    count: features.length,
    layerNames: layerNames.values as string[],
    features: columns,
    selections: groupSelections.map(({group, zooms: groupZooms, selections}) => ({
      key: group.key,
      zooms: groupZooms,
      selections: selections.map(selection => Uint32Array.from(selection, index => localIndices[index]))
    })),
    fills
  };
}

/**
 * Decodes a vector tile, runs the style filters on its features and triangulates its flat fills
 * in a worker (see `fill-worker.ts`), so that the main thread does not hold the tile's decode and
 * filters. Stateless: any worker of the pool can take any tile. The output is typed arrays, which
 * the worker transfers, and the key and value tables of the selected features.
 */
export const TileTask = {
  id: 'tangram-vector-tile',
  worker: {
    create: () => new Worker(new URL('./tile-task-worker.js', import.meta.url), {type: 'module'}),
    capabilities: {atomic: true, streaming: false}
  },
  process: (input: TileTaskInput): TileTaskResult => {
    try {
      return processTileTask(input);
    } catch (error) {
      return {error: error instanceof Error ? error.message : String(error)};
    }
  }
} satisfies Task<{input: TileTaskInput; output: TileTaskResult}>;
