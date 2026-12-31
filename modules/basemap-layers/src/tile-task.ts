// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import {getTileUnits, LOCAL_TILE_GRID, roundRing, type TileIndex} from './corner-arcs';
import {getFillRings, MAX_FILL_RINGS} from './fill-rings';
import {triangulateFillPolygons, type FillPolygons, type FillTriangles} from './fill-triangles';
import {bindStyleGlobalState} from './style-expression';
import {
  decodeTileFeatures,
  GEOMETRY_DEPTHS,
  GEOMETRY_TYPES,
  type TileDecodeOptions
} from './tile-decode';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {TileFilters} from './tile-filter';
import {sliceVectorTile, type VectorTileSlice} from './vector-tile-slice';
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
  /**
   * The distances of the `fill` style layers with a `fill-rounded-corner-distance`, in meters: the
   * polygons with arcs are triangulated for each one. Such a layer does not set `fill`.
   */
  cornerDistances?: number[];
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

/**
 * The polygons with rounded corners of the features that fills with a `fill-rounded-corner-distance`
 * draw, and their triangles. Feature `i` of `TileTaskResult.features` has the polygons
 * `fillPolygonStarts[i]` to `fillPolygonStarts[i + 1]`.
 */
export type TileTaskCorners = {
  /** The distance of the arcs, in meters. */
  distance: number;
  /** The tile that gave the arcs their size. */
  tile: TileIndex;
  fillPolygonStarts: Uint32Array;
  polygons: FillPolygons;
  triangles: FillTriangles;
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
      /** The polygons with rounded corners, for each distance of the groups, if there is one. */
      corners?: TileTaskCorners[];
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

/** Writes the geometry of the MVT decoder's feature `index` (see `TaskTile.writeGeometry`). */
function writeDecodedGeometry(
  features: readonly any[],
  index: number,
  lengths: List<Uint32Array>,
  positions: List<Float64Array>
): number {
  const geometry = features[index].geometry;
  const type = GEOMETRY_TYPES.indexOf(geometry?.type);
  if (type < 0) {
    throw new Error(`A tile feature has the geometry type ${geometry?.type}`);
  }
  writeCoordinates(geometry.coordinates, GEOMETRY_DEPTHS[type], lengths, positions);
  return type;
}

/**
 * Writes the features at `indices` of `features` in columns (see `TileTaskFeatures`), with the
 * geometry that `writeGeometry` writes for each one. With `checkFields`, the features are those
 * of the MVT decoder, and a feature with another field fails the task.
 */
function writeFeatures(
  features: any[],
  indices: Uint32Array,
  {writeGeometry, writeProperties, getTables}: TaskTile,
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
  for (let i = 0; i < count; i++) {
    const feature = features[indices[i]];
    if (checkFields) {
      for (const key in feature) {
        if (!FEATURE_KEYS.has(key)) {
          throw new Error(`A tile feature has the field ${key}`);
        }
      }
    }
    geometryTypes[i] = writeGeometry(indices[i], lengths, positions);
    lengthStarts[i + 1] = lengths.length;
    positionStarts[i + 1] = positions.length;
    if (feature.id !== undefined) {
      if (typeof feature.id !== 'number') {
        throw new Error('A tile feature has an id that is not a number');
      }
      hasIds[i] = 1;
      ids[i] = feature.id;
    }
    writeProperties(indices[i], properties);
    propertyStarts[i + 1] = properties.length / 2;
    const featureProperties = feature.properties || {};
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
    ...getTables()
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

/** The rings of a polygon as nested arrays, from the positions of the columns. */
function getNestedRings(
  positions: Float64Array,
  rings: {start: number; length: number}[]
): number[][][] {
  return rings.map(({start, length}) =>
    Array.from({length}, (_, i) => [positions[(start + i) * 2], positions[(start + i) * 2 + 1]])
  );
}

/**
 * The polygons that the fills of the selected features draw, flat, from the columns of the
 * features: the same `FillPolygons` as `flattenFillPolygons` makes from the polygons of
 * `getFeatureFillPolygons`, without nested arrays.
 */
class FillPolygonWriter {
  private readonly positions = new List(Float64Array);
  private readonly ringStarts = new List(Uint32Array);
  private readonly polygonStarts = new List(Uint32Array);

  /** With `editRing`, the polygons have the rings that it returns. */
  constructor(private readonly editRing?: (ring: number[][]) => number[][]) {
    this.polygonStarts.push(0);
  }

  get polygonCount(): number {
    return this.polygonStarts.length - 1;
  }

  /** Adds the polygons of feature `local` of `columns`, if it is a polygon or multipolygon. */
  addFeature(columns: TileTaskFeatures, local: number): void {
    const type = GEOMETRY_TYPES[columns.geometryTypes[local]];
    if (type !== 'Polygon' && type !== 'MultiPolygon') {
      return;
    }
    const {lengths, positions} = columns;
    let lengthIndex = columns.lengthStarts[local];
    let position = columns.positionStarts[local] / 2;
    const polygonCount = type === 'Polygon' ? 1 : lengths[lengthIndex++];
    for (let polygon = 0; polygon < polygonCount; polygon++) {
      const ringCount = lengths[lengthIndex++];
      const rings: {start: number; length: number}[] = [];
      for (let ring = 0; ring < ringCount; ring++) {
        const length = lengths[lengthIndex++];
        rings.push({start: position, length});
        position += length;
      }
      this.addPolygon(positions, rings);
    }
  }

  private addPolygon(positions: Float64Array, rings: {start: number; length: number}[]): void {
    if (this.editRing) {
      for (const ring of getFillRings(getNestedRings(positions, rings))) {
        this.ringStarts.push(this.positions.length / 2);
        for (const [x, y] of this.editRing(ring)) {
          this.positions.push(x || 0);
          this.positions.push(y || 0);
        }
      }
      this.polygonStarts.push(this.ringStarts.length);
      return;
    }
    let kept = rings;
    if (rings.length > MAX_FILL_RINGS) {
      // The rings that `getFillRings` keeps of the same rings as nested arrays.
      const nested = getNestedRings(positions, rings);
      const keptRings = new Set(getFillRings(nested));
      kept = rings.filter((_, index) => keptRings.has(nested[index]));
    }
    for (const {start, length} of kept) {
      this.ringStarts.push(this.positions.length / 2);
      for (let i = start * 2; i < (start + length) * 2; i++) {
        // A coordinate that is not a number is 0, as in `flattenFillPolygons`.
        this.positions.push(positions[i] || 0);
      }
    }
    this.polygonStarts.push(this.ringStarts.length);
  }

  toFillPolygons(): FillPolygons {
    this.ringStarts.push(this.positions.length / 2);
    return {
      positions: this.positions.toArray(),
      ringStarts: this.ringStarts.toArray(),
      polygonStarts: this.polygonStarts.toArray()
    };
  }
}

/**
 * The property keys that the filters of `groups` can read: each string in a filter (a superset
 * of the keys of `get`, `has` and the legacy filters). Null when a filter can read a key that is
 * not a string of the filter: `["properties"]`, or `get` or `has` of a computed key.
 */
export function getFilterPropertyKeys(groups: readonly TileTaskFilterGroup[]): Set<string> | null {
  const keys = new Set<string>();
  const add = (value: unknown): boolean => {
    if (typeof value === 'string') {
      keys.add(value);
      return true;
    }
    if (Array.isArray(value)) {
      const [operator, key] = value;
      if (operator === 'properties') {
        return false;
      }
      if ((operator === 'get' || operator === 'has') && typeof key !== 'string') {
        return false;
      }
      return value.every(add);
    }
    if (value && typeof value === 'object') {
      return Object.values(value).every(add);
    }
    return true;
  };
  return groups.every(group => add(group.filter)) ? keys : null;
}

/**
 * The features of the tile for the filters, and the geometry of each one on demand: from
 * `readTaskTile`, which decodes the geometry only of the selected features, or from the MVT
 * decoder for a tile that `readTaskTile` does not read.
 */
function readTile(
  bytes: ArrayBuffer,
  mvt: TileDecodeOptions,
  keys: ReadonlySet<string> | null
): TaskTile & {decoded: boolean} {
  let tile: TaskTile | null = null;
  try {
    tile = readTaskTile(bytes, mvt, keys);
  } catch {
    // The decoder reads the tile below, or reports why it cannot.
  }
  if (tile) {
    const {features, getGeometry, writeGeometry, writeProperties, getTables} = tile;
    const read =
      <ArgsT extends unknown[], ResultT>(get: (...args: ArgsT) => ResultT) =>
      (...args: ArgsT): ResultT => {
        try {
          return get(...args);
        } catch (error) {
          throw error instanceof TaskTileReadError ? error : new TaskTileReadError(String(error));
        }
      };
    return {
      features,
      getGeometry: read(getGeometry),
      writeGeometry: read(writeGeometry),
      writeProperties: read(writeProperties),
      getTables,
      decoded: false
    };
  }
  return getDecodedTile(decodeTileFeatures(bytes, mvt));
}

/** The features of the MVT decoder as a `TaskTile`. */
function getDecodedTile(features: any[]): TaskTile & {decoded: boolean} {
  const keys = new ValueTable();
  const values = new ValueTable();
  return {
    features,
    getGeometry: index => features[index].geometry,
    writeGeometry: (index, lengths, positions) =>
      writeDecodedGeometry(features, index, lengths as List<Uint32Array>, positions as List<Float64Array>),
    writeProperties: (index, pairs) => {
      const properties = features[index].properties || {};
      for (const key of Object.keys(properties)) {
        pairs.push(keys.get(key));
        pairs.push(values.get(properties[key]));
      }
    },
    getTables: () => ({keys: keys.values as string[], values: values.values}),
    decoded: true
  };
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
    const keys = getFilterPropertyKeys(input.groups);
    return processTile(input, readTile(input.bytes, input.mvt, keys));
  } catch (error) {
    if (!(error instanceof TaskTileReadError)) {
      throw error;
    }
    // A selected feature has geometry that `readTaskTile` does not read as the decoder does.
    return processTile(input, getDecodedTile(decodeTileFeatures(input.bytes, input.mvt)));
  }
}

function processTile(
  {mvt, groups, zooms}: TileTaskInput,
  tile: TaskTile & {decoded: boolean}
): TileTaskResult {
  const {features} = tile;
  const groupFilterList = groups.map(getGroupFilter);
  const {tileIndex} = mvt;
  const pass = workerFilters.createTilePass(
    features,
    tileIndex && {
      index: tileIndex,
      getGeometry: feature => (tile.decoded ? feature.geometry : tile.getGeometry(feature.index))
    }
  );
  // The index of a feature in the tile: `TaskTileFeature.index`, or by object for the decoder's.
  let getIndex = (feature: any): number => feature.index;
  if (tile.decoded) {
    const featureIndices = new Map<unknown, number>();
    features.forEach((feature, index) => featureIndices.set(feature, index));
    getIndex = feature => featureIndices.get(feature)!;
  }

  // The features that each group selects, by their index in the tile.
  const groupSelections = groups.map((group, groupIndex) => {
    const {styleLayer, readsZoom} = groupFilterList[groupIndex];
    const groupZooms = readsZoom ? zooms : [mvt.tileIndex?.z ?? 0];
    return {
      group,
      zooms: readsZoom ? zooms : null,
      selections: groupZooms.map(zoom =>
        pass.filter(styleLayer, zoom).map(getIndex)
      )
    };
  });

  // The features that some group selects, in tile order.
  const isSelected = new Uint8Array(features.length);
  const isFilled = new Uint8Array(features.length);
  /** The features that fills with rounded corners draw, by distance. */
  const roundedFeatures = new Map<number, Uint8Array>();
  for (const {group, selections} of groupSelections) {
    // The arcs need the size of the tile, and positions from 0 to 1 across it.
    const distances = tileIndex && mvt.coordinates === 'local' ? (group.cornerDistances ?? []) : [];
    const drawn = distances.map(distance => {
      const isRounded = roundedFeatures.get(distance) ?? new Uint8Array(features.length);
      roundedFeatures.set(distance, isRounded);
      return isRounded;
    });
    if (group.fill) {
      drawn.push(isFilled);
    }
    for (const selection of selections) {
      for (const index of selection) {
        isSelected[index] = 1;
        for (const isDrawn of drawn) {
          isDrawn[index] = 1;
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
  const columns = writeFeatures(features, indices, tile, layerNames, mvt.layerProperty, tile.decoded);

  /** The polygons of the features that `isDrawn` marks, and those of each feature. */
  const writePolygons = (writer: FillPolygonWriter, isDrawn: Uint8Array) => {
    const fillPolygonStarts = new Uint32Array(selected.length + 1);
    selected.forEach((index, local) => {
      if (isDrawn[index]) {
        writer.addFeature(columns, local);
      }
      fillPolygonStarts[local + 1] = writer.polygonCount;
    });
    return writer.polygonCount > 0 ? {fillPolygonStarts, polygons: writer.toFillPolygons()} : null;
  };
  const filled = writePolygons(new FillPolygonWriter(), isFilled);
  const fills = filled && {
    triangles: triangulateFillPolygons(filled.polygons),
    fillPolygonStarts: filled.fillPolygonStarts
  };
  const corners: TileTaskCorners[] = [];
  for (const [distance, isRounded] of roundedFeatures) {
    const tileUnits = getTileUnits(distance, tileIndex!);
    const rounded = writePolygons(
      new FillPolygonWriter(ring => roundRing(ring, tileUnits, LOCAL_TILE_GRID)),
      isRounded
    );
    if (rounded) {
      corners.push({distance, tile: tileIndex!, ...rounded, triangles: triangulateFillPolygons(rounded.polygons)});
    }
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
    fills,
    ...(corners.length > 0 ? {corners} : {})
  };
}

/** A tile to cut out of the bytes of an ancestor, for a missing tile of a `sparse` source. */
export type TileSliceInput = {bytes: ArrayBuffer; slice: VectorTileSlice};

/** The bytes of the cut tile (see `sliceVectorTile`). */
export type TileSliceResult = {bytes: ArrayBuffer} | {error: string};

function isSliceInput(input: TileTaskInput | TileSliceInput): input is TileSliceInput {
  return 'slice' in input;
}

/**
 * Decodes a vector tile, runs the style filters on its features and triangulates its flat fills
 * in a worker (see `fill-worker.ts`), so that the main thread does not hold the tile's decode and
 * filters. Stateless: any worker of the pool can take any tile. It also cuts the missing
 * tiles of `sparse` sources out of their ancestors (see `TileSliceInput`). The output is typed arrays, which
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
      // `sliceTileInWorker` sends the other input, and reads the other output.
      return isSliceInput(input)
        ? ({bytes: sliceVectorTile(input.bytes, input.slice)} as never)
        : processTileTask(input);
    } catch (error) {
      return {error: error instanceof Error ? error.message : String(error)};
    }
  }
} satisfies Task<{input: TileTaskInput; output: TileTaskResult}>;
