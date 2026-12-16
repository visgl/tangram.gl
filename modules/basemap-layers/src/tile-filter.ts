// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getFilterZoom} from './style-accessor';
import {
  type StyleEvaluationFeature,
  type StyleFilterCondition,
  type StyleFilterEvaluator,
  compileStyleFilterEvaluator,
  getStyleGeometryTypeName,
  toStyleEvaluationFeature
} from './style-expression';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';

type FilteredFeatures = {
  /** The filter's contents when the entry was made, so an in-place edit is detected. */
  filterSnapshot: string;
  sourceLayer: string | undefined;
  filterZoom: number | null;
  /** The tile content's length when it was filtered: content edited in place is filtered again. */
  length: number;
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
const filteredFeatureCache = new WeakMap<any[], WeakMap<BasemapStyleLayer, FilteredFeatures>>();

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

/**
 * The style filters of one generation of a vector tile layer. It takes the contents of each style
 * layer's filter once per generation, rather than once per tile. Make a new one each time the tile
 * layers are generated.
 */
export class TileFilters {
  private snapshots = new Map<BasemapStyleLayer, string>();

  /** The contents of the style layer's filter, as the filter cache compares them. */
  getSnapshot(styleLayer: BasemapStyleLayer): string {
    let snapshot = this.snapshots.get(styleLayer);
    if (snapshot === undefined) {
      snapshot = styleLayer.filter === undefined ? '' : JSON.stringify(styleLayer.filter);
      this.snapshots.set(styleLayer, snapshot);
    }
    return snapshot;
  }

  /**
   * Starts to filter the content of one tile. Use the returned pass for all style layers of the
   * tile in one render, and do not keep it: it holds data made from the features as they are now.
   */
  forTile(features: any[]): TileFilterPass {
    return new TileFilterPass(this, features);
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
  private readonly features: any[];
  /** The evaluation features per source layer group, by feature index, made when first read. */
  private evaluationFeatures: Map<any[], (StyleEvaluationFeature | undefined)[]> | null = null;
  /** The results of this pass by source layer, filter zoom and filter contents. */
  private results: Map<string, any[]> | null = null;

  constructor(filters: TileFilters, features: any[]) {
    this.filters = filters;
    this.features = features;
  }

  /** The features of the tile that `styleLayer` draws at `zoom`, in tile order. */
  filter(styleLayer: BasemapStyleLayer, zoom: number): any[] {
    const {features} = this;
    const sourceLayer = styleLayer['source-layer'];
    const {filter} = styleLayer;
    if (!sourceLayer && !filter) {
      return features;
    }

    const filterSnapshot = this.filters.getSnapshot(styleLayer);
    // MapLibre evaluates `["zoom"]` in filters at integer zooms.
    const filterZoom = filterSnapshot.includes('["zoom"]') ? getFilterZoom(zoom) : null;
    let byStyleLayer = filteredFeatureCache.get(features);
    if (!byStyleLayer) {
      byStyleLayer = new WeakMap();
      filteredFeatureCache.set(features, byStyleLayer);
    }
    const cached = byStyleLayer.get(styleLayer);
    if (
      cached &&
      cached.filterSnapshot === filterSnapshot &&
      cached.sourceLayer === sourceLayer &&
      cached.filterZoom === filterZoom &&
      cached.length === features.length
    ) {
      return cached.features;
    }

    const sourceFeatures = sourceLayer ? getSourceLayerFeatures(features, sourceLayer) : features;
    const filtered = filter
      ? this.filterSourceFeatures(sourceFeatures, sourceLayer, filter, filterSnapshot, zoom)
      : sourceFeatures;
    byStyleLayer.set(styleLayer, {
      filterSnapshot,
      sourceLayer,
      filterZoom,
      length: features.length,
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

  /** The features that `evaluator` selects, in order. */
  private evaluate(
    sourceFeatures: any[],
    evaluator: StyleFilterEvaluator,
    globalProperties: Record<string, unknown>
  ): any[] {
    const {conditions, evaluate} = evaluator;
    let evaluationFeatures = this.evaluationFeatures?.get(sourceFeatures);
    if (!evaluationFeatures) {
      evaluationFeatures = new Array(sourceFeatures.length);
      (this.evaluationFeatures ||= new Map()).set(sourceFeatures, evaluationFeatures);
    }
    const filtered: any[] = [];
    for (let index = 0; index < sourceFeatures.length; index++) {
      const feature = sourceFeatures[index];
      if (conditions.length > 0 && !meetsConditions(feature, conditions)) {
        continue;
      }
      let evaluationFeature = evaluationFeatures[index];
      if (!evaluationFeature) {
        evaluationFeature = toStyleEvaluationFeature(feature);
        evaluationFeatures[index] = evaluationFeature;
      }
      if (evaluate(globalProperties, evaluationFeature)) {
        filtered.push(feature);
      }
    }
    return filtered;
  }
}

/** Whether `feature` meets each of `conditions` (see `StyleFilterCondition`). */
function meetsConditions(feature: any, conditions: readonly StyleFilterCondition[]): boolean {
  for (let index = 0; index < conditions.length; index++) {
    const {key, values} = conditions[index];
    const value = key === null ? getStyleGeometryTypeName(feature) : feature.properties?.[key];
    if (!values.includes(value)) {
      return false;
    }
  }
  return true;
}
