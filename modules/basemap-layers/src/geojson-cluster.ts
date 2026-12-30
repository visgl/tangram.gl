// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The `reduce` step of the `clusterProperties` of a GeoJSON source, for the operators that need no
 * expression engine. The worker that indexes the source does not have that engine: with it, the
 * worker would be more than three times as large. This module runs in the worker and on the main
 * thread, and imports nothing.
 */

/** The value of a cluster after one more point or cluster: from its value so far and that value. */
type ClusterReducer = (accumulated: unknown, value: unknown) => unknown;

/** Reduces numbers. Another type gives `null`, and so does a result that is not a number. */
function reduceNumbers(reduce: (accumulated: number, value: number) => number): ClusterReducer {
  return (accumulated, value) => {
    if (typeof accumulated !== 'number' || typeof value !== 'number') {
      return null;
    }
    const result = reduce(accumulated, value);
    return Number.isNaN(result) ? null : result;
  };
}

/**
 * Reduces booleans. The value `last` is the result without a look at the next value. Another type
 * gives `null`.
 */
function reduceBooleans(last: boolean): ClusterReducer {
  return (accumulated, value) => {
    if (accumulated === last) {
      return last;
    }
    return typeof accumulated === 'boolean' && typeof value === 'boolean' ? value : null;
  };
}

/**
 * The reducers by operator. Each one gives the value of the style specification's expression
 * `[operator, ["accumulated"], ["get", key]]`, which is `null` where that expression fails. The
 * values of `concat` are texts, or `null` (see `compileClusterProperties`).
 */
export const CLUSTER_REDUCERS = {
  '+': reduceNumbers((accumulated, value) => accumulated + value),
  '*': reduceNumbers((accumulated, value) => accumulated * value),
  max: reduceNumbers(Math.max),
  min: reduceNumbers(Math.min),
  any: reduceBooleans(true),
  all: reduceBooleans(false),
  concat: (accumulated, value) => `${accumulated ?? ''}${value ?? ''}`,
  coalesce: (accumulated, value) => accumulated ?? value ?? null
} as const satisfies Record<string, ClusterReducer>;

/** An operator that {@link CLUSTER_REDUCERS} knows. */
export type ClusterOperator = keyof typeof CLUSTER_REDUCERS;

/** The operator that reduces each property of `clusterProperties`, by property name. */
export type ClusterOperators = Record<string, ClusterOperator>;

/** The properties of a point or a cluster. A GeoJSON feature can have none. */
type Properties = Record<string, unknown> | null | undefined;

/** The functions with which geojson-vt makes the properties of a cluster (its `clusterOptions`). */
export type ClusterFunctions = {
  /** The values that a point gives to its cluster. Each call returns a new object. */
  map: (properties: Properties) => Record<string, unknown>;
  /** Adds the values of a point or a cluster to those of a cluster, in place. */
  reduce: (accumulated: Record<string, unknown>, values: Record<string, unknown>) => void;
};

/** The `reduce` function of geojson-vt for one operator for each property. */
export function getClusterReduce(operators: ClusterOperators): ClusterFunctions['reduce'] {
  const reducers = Object.entries(operators).map(
    ([key, operator]) => [key, CLUSTER_REDUCERS[operator]] as const
  );
  return (accumulated, values) => {
    for (const [key, reduce] of reducers) {
      accumulated[key] = reduce(accumulated[key], values[key]);
    }
  };
}

/** The values that the points of a source give to their clusters, by their `properties` object. */
export type ClusterValues = Map<unknown, Record<string, unknown>>;

/** The functions that make the properties of clusters from `values`, with one operator for each. */
export function getClusterFunctions(
  values: ClusterValues,
  operators: ClusterOperators
): ClusterFunctions {
  return {
    map: properties => ({...values.get(properties)}),
    reduce: getClusterReduce(operators)
  };
}
