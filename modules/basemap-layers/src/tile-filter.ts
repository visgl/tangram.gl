// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getFilterZoom} from './style-accessor';
import {
  getBoundGlobalState,
  getSymbolTileFilter,
  type StyleEvaluationFeature,
  type StyleFilterCondition,
  type StyleFilterEvaluator,
  compileStyleFilterEvaluator,
  getStyleGeometryTypeName,
  toStyleEvaluationFeature
} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {isTileFeatures, type TileFeatures} from './tile-features';
import {bindTileGeometry, getTileGeometry, isReadingGeometry} from './tile-geometry';

/** A vector tile's content: its features, or the features that the tile worker decoded. */
export type TileContent = any[] | TileFeatures;

/** The count of features in a tile's content. */
export function getTileContentLength(content: TileContent): number {
  return isTileFeatures(content) ? content.featureCount : content.length;
}

/**
 * The key of the features that a style layer's filter selects in a tile: style layers with the
 * same source layer, filter contents (`snapshot`, see `TileFilters.getSnapshot`) and global state
 * select the same features. The tile worker returns its selections by this key (see `TileTask`).
 * Undefined for a filter whose global state cannot be sent to a worker: a state that JSON does not
 * keep unchanged (see `isJsonValue`), so that the worker would read a different state.
 */
export function getTileFilterKey(styleLayer: BasemapStyleLayer, snapshot: string): string | undefined {
  let state = '';
  if (snapshot.includes('"global-state"')) {
    const globalState = getBoundGlobalState(styleLayer.filter) ?? null;
    if (!isJsonValue(globalState)) {
      return undefined;
    }
    state = JSON.stringify(globalState);
  }
  return `${styleLayer['source-layer'] ?? ''}\u0000${snapshot}\u0000${state}`;
}

/**
 * Whether JSON keeps a value unchanged: null, a boolean, a string, a finite number other than
 * `-0`, or a plain array or plain object of such values, without cycles and without a `toJSON`
 * method. JSON makes `NaN`, `Infinity` and array holes null, a `Date` a string, and drops
 * `undefined` and functions.
 */
function isJsonValue(value: unknown, parents: unknown[] = []): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && !Object.is(value, -0);
  }
  if (typeof value !== 'object' || parents.includes(value)) {
    return false;
  }
  // JSON writes the result of a `toJSON` method, not the value.
  if (typeof (value as {toJSON?: unknown}).toJSON === 'function') {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  const isPlain = Array.isArray(value)
    ? prototype === Array.prototype
    : prototype === Object.prototype || prototype === null;
  if (!isPlain) {
    return false;
  }
  parents.push(value);
  const values = Array.isArray(value) ? Array.from(value) : Object.values(value);
  const result = values.every(item => isJsonValue(item, parents));
  parents.pop();
  return result;
}

type FilteredFeatures = {
  /** The filter's contents when the entry was made, so an in-place edit is detected. */
  filterSnapshot: string;
  sourceLayer: string | undefined;
  filterZoom: number | null;
  /** The tile content's length when it was filtered: content edited in place is filtered again. */
  length: number;
  /** The tile, for a style layer that reads the geometry, whose tiles can share their content. */
  tileKey: string;
  features: any[];
};

/**
 * The latest filtered features per tile content and style layer. Tile sublayers regenerate at
 * every style zoom step; handing them the same array keeps deck.gl from seeing a data change, so
 * only zoom-dependent accessors recompute instead of every feature being re-tessellated. The
 * entry is reused while the contents of the style layer's `filter`, its `source-layer` and (for
 * filters that read `["zoom"]`) the integer zoom are unchanged, so a filter edited in place is
 * re-applied, as `compileStyleFilter` recompiles it.
 */
const filteredFeatureCache = new WeakMap<TileContent, WeakMap<BasemapStyleLayer, FilteredFeatures>>();

/**
 * The features of each tile content by source layer, in tile order, and the content's length when
 * they were split: content whose length changes, edited in place, is split again.
 */
const sourceLayerFeatureCache = new WeakMap<
  any[],
  {length: number; bySourceLayer: Map<unknown, any[]>}
>();

function getSourceLayerFeatures(features: any[], sourceLayer: string): any[] {
  const cached = sourceLayerFeatureCache.get(features);
  let bySourceLayer = cached?.length === features.length ? cached.bySourceLayer : undefined;
  if (!bySourceLayer) {
    bySourceLayer = new Map();
    for (const feature of features) {
      const layerName = feature.properties?.layerName;
      let group = bySourceLayer.get(layerName);
      if (!group) {
        group = [];
        bySourceLayer.set(layerName, group);
      }
      group.push(feature);
    }
    sourceLayerFeatureCache.set(features, {length: features.length, bySourceLayer});
  }
  return bySourceLayer.get(sourceLayer) || [];
}

/** The tile that a content belongs to. */
export type FilteredTile = {
  index: {x: number; y: number; z: number};
  /** The geometry of a feature without a `geometry` of its own, in tile-local coordinates. */
  getGeometry?: (feature: any) => any;
};

/**
 * The style filters of one generation of a vector tile layer. It takes the contents of each style
 * layer's filter once per generation, rather than once per tile. Make a new one each time the tile
 * layers are generated.
 */
export class TileFilters {
  private filters = new Map<BasemapStyleLayer, {filter: unknown; snapshot: string}>();
  private geometryReaders = new Map<BasemapStyleLayer, boolean>();

  /**
   * The filter that the style layer applies to a tile, and its contents: the style layer's filter, or
   * for a symbol layer the part that does not read the camera (see `getSymbolTileFilter`).
   */
  private getEntry(styleLayer: BasemapStyleLayer): {filter: unknown; snapshot: string} {
    let entry = this.filters.get(styleLayer);
    if (!entry) {
      const snapshot = styleLayer.filter === undefined ? '' : JSON.stringify(styleLayer.filter);
      entry = {filter: styleLayer.filter, snapshot};
      if (styleLayer.type === 'symbol') {
        const filter = getSymbolTileFilter(styleLayer.filter, snapshot);
        if (filter !== styleLayer.filter) {
          entry = {filter, snapshot: filter === undefined ? '' : JSON.stringify(filter)};
        }
      }
      this.filters.set(styleLayer, entry);
    }
    return entry;
  }

  /** The filter that the style layer applies to a tile. Undefined if it selects all features. */
  getFilter(styleLayer: BasemapStyleLayer): unknown {
    return this.getEntry(styleLayer).filter;
  }

  /** The contents of the style layer's tile filter, as the filter cache compares them. */
  getSnapshot(styleLayer: BasemapStyleLayer): string {
    return this.getEntry(styleLayer).snapshot;
  }

  /** Whether the filter or a property of the style layer reads the geometry of the features. */
  isReadingGeometry(styleLayer: BasemapStyleLayer): boolean {
    let isReading = this.geometryReaders.get(styleLayer);
    if (isReading === undefined) {
      const {filter, layout, paint} = styleLayer;
      isReading = [filter, ...Object.values(layout ?? {}), ...Object.values(paint ?? {})].some(
        isReadingGeometry
      );
      this.geometryReaders.set(styleLayer, isReading);
    }
    return isReading;
  }

  /**
   * Starts to filter the content of one tile. Use the returned pass for all style layers of the
   * tile in one render, and do not keep it: it holds data made from the features as they are now.
   * `within` and `distance` read the geometry of the features in `tile`.
   */
  createTilePass(features: TileContent, tile?: FilteredTile): TileFilterPass {
    return new TileFilterPass(this, features, tile);
  }
}

/**
 * The style filters of one tile in one render. Style layers with the same source layer and filter
 * share one result. Each feature gets one evaluation feature, which all filters read. A filtered
 * result is kept per tile content and style layer for the next renders (see
 * `filteredFeatureCache`).
 */
export class TileFilterPass {
  private readonly filters: TileFilters;
  private readonly content: TileContent;
  private readonly tile?: FilteredTile;
  /** The arrays whose features this pass gave their geometry. */
  private boundFeatures: Set<any[]> | null = null;
  /** The evaluation features per source layer group, by feature index, made when first read. */
  private evaluationFeatures: Map<any[], (StyleEvaluationFeature | undefined)[]> | null = null;
  /** The results of this pass by source layer, filter zoom and filter contents. */
  private results: Map<string, any[]> | null = null;
  /**
   * Per source layer group, per condition key (see `StyleFilterCondition`): the indices of the
   * features by the value that a condition compares, in tile order. Made when first read.
   */
  private conditionIndices: Map<any[], Map<string | null, Map<unknown, number[]>>> | null = null;

  constructor(filters: TileFilters, content: TileContent, tile?: FilteredTile) {
    this.filters = filters;
    this.content = content;
    this.tile = tile;
  }

  /**
   * The features of the tile that `styleLayer` draws at `zoom`, in tile order. For a tile that the
   * tile worker filtered, the worker's selection, else the features that the filter selects here.
   */
  filter(styleLayer: BasemapStyleLayer, zoom: number): any[] {
    const {content} = this;
    if (!this.tile || !this.filters.isReadingGeometry(styleLayer)) {
      return this.select(styleLayer, zoom);
    }
    if (!isTileFeatures(content)) {
      this.bindGeometry(content);
      return this.select(styleLayer, zoom);
    }
    // The features that the tile worker selected are made when they are read.
    const features = this.select(styleLayer, zoom);
    this.bindGeometry(features);
    return features;
  }

  /** Gives features of the tile their geometry, once in this pass. */
  private bindGeometry(features: any[]): void {
    const {tile} = this;
    if (tile && !this.boundFeatures?.has(features)) {
      (this.boundFeatures ||= new Set()).add(features);
      bindTileGeometry(features, tile.index, tile.getGeometry);
    }
  }

  private select(styleLayer: BasemapStyleLayer, zoom: number): any[] {
    const {content} = this;
    const tileFeatures = isTileFeatures(content) ? content : null;
    const sourceLayer = styleLayer['source-layer'];
    const filter = this.filters.getFilter(styleLayer);
    // `false` is a filter too: it selects no features.
    const hasFilter = filter !== undefined && filter !== null;
    if (!sourceLayer && !hasFilter) {
      return tileFeatures ? tileFeatures.getAll() : (content as any[]);
    }

    const filterSnapshot = this.filters.getSnapshot(styleLayer);
    // MapLibre evaluates `["zoom"]` in filters at integer zooms.
    const filterZoom = filterSnapshot.includes('["zoom"]') ? getFilterZoom(zoom) : null;
    const length = getTileContentLength(content);
    let byStyleLayer = filteredFeatureCache.get(content);
    if (!byStyleLayer) {
      byStyleLayer = new WeakMap();
      filteredFeatureCache.set(content, byStyleLayer);
    }
    const tileKey =
      this.tile && this.filters.isReadingGeometry(styleLayer)
        ? `${this.tile.index.z}/${this.tile.index.x}/${this.tile.index.y}`
        : '';
    const cached = byStyleLayer.get(styleLayer);
    if (
      cached &&
      cached.filterSnapshot === filterSnapshot &&
      cached.sourceLayer === sourceLayer &&
      cached.filterZoom === filterZoom &&
      cached.length === length &&
      cached.tileKey === tileKey
    ) {
      return cached.features;
    }

    let filtered: any[] | null = null;
    if (tileFeatures) {
      const key = getTileFilterKey(styleLayer, filterSnapshot);
      filtered = key === undefined ? null : tileFeatures.getSelection(key, getFilterZoom(zoom));
    }
    if (!filtered) {
      // The worker did not run this filter (a style changed since the tile loaded, or a zoom
      // outside those it ran): filter all features of the tile here.
      const features = tileFeatures ? tileFeatures.getAll() : (content as any[]);
      if (tileFeatures && this.filters.isReadingGeometry(styleLayer)) {
        this.bindGeometry(features);
      }
      const sourceFeatures = sourceLayer ? getSourceLayerFeatures(features, sourceLayer) : features;
      filtered = hasFilter
        ? this.filterSourceFeatures(sourceFeatures, sourceLayer, filter, filterSnapshot, zoom)
        : sourceFeatures;
    }
    byStyleLayer.set(styleLayer, {
      filterSnapshot,
      sourceLayer,
      filterZoom,
      length,
      tileKey,
      features: filtered
    });
    return filtered;
  }

  private filterSourceFeatures(
    sourceFeatures: any[],
    sourceLayer: string | undefined,
    filter: unknown,
    filterSnapshot: string,
    zoom: number
  ): any[] {
    if (sourceFeatures.length === 0) {
      return [];
    }
    // A filter that reads `["global-state", ...]` reads the state bound to its own array, so two
    // equal filters can select different features.
    const resultKey = filterSnapshot.includes('"global-state"')
      ? null
      : `${sourceLayer ?? ''}\u0000${getFilterZoom(zoom)}\u0000${filterSnapshot}`;
    const shared = resultKey === null ? undefined : this.results?.get(resultKey);
    if (shared) {
      // Each style layer gets its own array, as each one did before results were shared.
      return shared.slice();
    }

    const evaluator = compileStyleFilterEvaluator(filter, filterSnapshot);
    const filtered = this.evaluate(sourceFeatures, evaluator, {zoom: getFilterZoom(zoom)});
    if (resultKey !== null) {
      (this.results ||= new Map()).set(resultKey, filtered);
    }
    return filtered;
  }

  /**
   * The indices of the features of `sourceFeatures` that meet the condition of `conditions` that
   * the fewest features meet, in tile order. A feature that a condition does not list a value of
   * does not meet it (`values.includes` and a map compare values in the same way).
   */
  private getCandidates(sourceFeatures: any[], conditions: readonly StyleFilterCondition[]): ArrayLike<number> {
    let best: number[][] = [];
    let bestCount = Infinity;
    for (const {key, values} of conditions) {
      const index = this.getConditionIndex(sourceFeatures, key);
      const lists: number[][] = [];
      let count = 0;
      for (const value of new Set(values)) {
        const list = index.get(value);
        if (list) {
          lists.push(list);
          count += list.length;
        }
      }
      if (count < bestCount) {
        best = lists;
        bestCount = count;
      }
    }
    if (best.length <= 1) {
      return best[0] ?? [];
    }
    const candidates = new Uint32Array(bestCount);
    let offset = 0;
    for (const list of best) {
      candidates.set(list, offset);
      offset += list.length;
    }
    return candidates.sort();
  }

  /** The indices of the features of `sourceFeatures` by their value for `key`, in tile order. */
  private getConditionIndex(sourceFeatures: any[], key: string | null): Map<unknown, number[]> {
    let byKey = this.conditionIndices?.get(sourceFeatures);
    if (!byKey) {
      byKey = new Map();
      (this.conditionIndices ||= new Map()).set(sourceFeatures, byKey);
    }
    let index = byKey.get(key);
    if (!index) {
      index = new Map();
      for (let i = 0; i < sourceFeatures.length; i++) {
        const value = getConditionValue(sourceFeatures[i], key);
        const list = index.get(value);
        if (list) {
          list.push(i);
        } else {
          index.set(value, [i]);
        }
      }
      byKey.set(key, index);
    }
    return index;
  }

  /** The features that `evaluator` selects, in order. */
  private evaluate(
    sourceFeatures: any[],
    evaluator: StyleFilterEvaluator,
    globalProperties: Record<string, unknown>
  ): any[] {
    const {conditions, evaluate, readsGeometry} = evaluator;
    let evaluationFeatures = this.evaluationFeatures?.get(sourceFeatures);
    if (!evaluationFeatures) {
      evaluationFeatures = new Array(sourceFeatures.length);
      (this.evaluationFeatures ||= new Map()).set(sourceFeatures, evaluationFeatures);
    }
    const filtered: any[] = [];
    // Only the features that meet the condition with the fewest features can be selected.
    const candidates = conditions.length > 0 ? this.getCandidates(sourceFeatures, conditions) : null;
    const count = candidates ? candidates.length : sourceFeatures.length;
    for (let candidate = 0; candidate < count; candidate++) {
      const index = candidates ? candidates[candidate] : candidate;
      const feature = sourceFeatures[index];
      if (conditions.length > 0 && !isMatchingConditions(feature, conditions)) {
        continue;
      }
      let evaluationFeature = evaluationFeatures[index];
      if (!evaluationFeature) {
        evaluationFeature = toStyleEvaluationFeature(feature);
        evaluationFeatures[index] = evaluationFeature;
      }
      const geometry = readsGeometry ? getTileGeometry(feature) : undefined;
      if (evaluate(globalProperties, evaluationFeature, geometry)) {
        filtered.push(feature);
      }
    }
    return filtered;
  }
}

/** The value of `feature` that a condition with `key` compares (see `StyleFilterCondition`). */
function getConditionValue(feature: any, key: string | null): unknown {
  return key === null ? getStyleGeometryTypeName(feature) : feature.properties?.[key];
}

/** Whether `feature` meets each of `conditions` (see `StyleFilterCondition`). */
function isMatchingConditions(feature: any, conditions: readonly StyleFilterCondition[]): boolean {
  for (let index = 0; index < conditions.length; index++) {
    const {key, values} = conditions[index];
    const value = getConditionValue(feature, key);
    if (!values.includes(value)) {
      return false;
    }
  }
  return true;
}
