// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  CLUSTER_REDUCERS,
  getClusterReduce,
  type ClusterFunctions,
  type ClusterOperator,
  type ClusterOperators
} from './geojson-cluster';
import {compileSourceExpression, toPlainValue} from './style-expression';
import type {BasemapSource} from './style-resolver';

/** The compiled `clusterProperties` of a GeoJSON source. */
export type ClusterProperties = ClusterFunctions & {
  /**
   * The operator of each `reduce` expression, or `null` if one of them is not an operator of
   * `CLUSTER_REDUCERS`. The worker has no expression engine, so it reduces with operators only.
   */
  operators: ClusterOperators | null;
};

/** The compiled expressions of a GeoJSON source. They run on the main thread. */
export type GeoJsonExpressions = {
  /** Whether the source has a feature of its FeatureCollection, for a source with a `filter`. */
  filter: ((feature: unknown) => boolean) | null;
  /** The `clusterProperties` of a source with `cluster`. */
  clusterProperties: ClusterProperties | null;
};

/**
 * The operator of a `reduce` expression: the operator itself, or that of its long form
 * `[operator, ["accumulated"], ["get", key]]`. Undefined for an expression that the worker cannot
 * reduce.
 */
function getClusterOperator(reduce: unknown, key: string): ClusterOperator | undefined {
  const isLongForm =
    Array.isArray(reduce) &&
    JSON.stringify(reduce.slice(1)) === JSON.stringify([['accumulated'], ['get', key]]);
  const operator = isLongForm ? reduce[0] : reduce;
  return (Object.keys(CLUSTER_REDUCERS) as ClusterOperator[]).find(known => known === operator);
}

/**
 * Compiles the `clusterProperties` of a GeoJSON source, as MapLibre GL JS compiles them. Each entry
 * is `[reduce, map]`: `map` gives the value of a point from its properties, and `reduce` adds the
 * value of a point or a cluster, `["get", key]`, to that of a cluster, `["accumulated"]`.
 */
function compileClusterProperties(definition: Record<string, [unknown, unknown]>): ClusterProperties {
  const keys = Object.keys(definition);
  const operators: ClusterOperators = {};
  const compiled = keys.map(key => {
    const [reduce, map] = definition[key];
    const operator = getClusterOperator(reduce, key);
    if (operator) {
      operators[key] = operator;
    }
    const path = `clusterProperties.${key}`;
    return {
      key,
      // The worker joins texts only. The expression engine makes the text of another value.
      map: compileSourceExpression(operator === 'concat' ? ['concat', map] : map, `${path}[1]`),
      reduce: compileSourceExpression(
        typeof reduce === 'string' ? [reduce, ['accumulated'], ['get', key]] : reduce,
        `${path}[0]`
      )
    };
  });
  const isReducedByOperators = Object.keys(operators).length === keys.length;
  return {
    operators: isReducedByOperators ? operators : null,
    map: properties => {
      const feature = {properties};
      const values: Record<string, unknown> = {};
      for (const {key, map} of compiled) {
        values[key] = isReducedByOperators ? toPlainValue(map(feature)) : map(feature);
      }
      return values;
    },
    reduce: isReducedByOperators
      ? getClusterReduce(operators)
      : (accumulated, properties) => {
          const feature = {properties};
          for (const {key, reduce} of compiled) {
            accumulated[key] = reduce(feature, accumulated[key]);
          }
        }
  };
}

/**
 * Compiles the `filter` and the `clusterProperties` of a GeoJSON source, as MapLibre GL JS compiles
 * them. Throws if one of their expressions is not valid: MapLibre then draws nothing of the source.
 */
export function compileGeoJsonExpressions(source: BasemapSource): GeoJsonExpressions {
  const {filter, cluster, clusterProperties} = source;
  // As in MapLibre, a filter without an expression selects every feature.
  const hasFilter = typeof filter === 'boolean' || Boolean((filter as unknown[] | null)?.length);
  const isSelected = hasFilter ? compileSourceExpression(filter, 'filter', 'boolean') : null;
  return {
    filter: isSelected && (feature => Boolean(isSelected(feature))),
    clusterProperties:
      cluster && clusterProperties
        ? compileClusterProperties(clusterProperties as Record<string, [unknown, unknown]>)
        : null
  };
}
