// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FillConverter} from './fill-triangles';

/**
 * The lines and rings of a tile's features in a projected view, flat, for the projected worker
 * (see `projectPaths`): path `p` has the positions `pathStarts[p]` to `pathStarts[p + 1]`. The
 * positions are the densified longitude/latitude positions of `getTileFeaturesInLngLat`, with
 * three values each, as deck.gl's `PathLayer` reads them.
 */
export type PathPositions = {
  /** The longitude, latitude and elevation of each position. */
  positions: Float64Array;
  /** The first position of each path, and the number of positions at the end. */
  pathStarts: Uint32Array;
};

/**
 * The positions of `PathPositions` in the projection of a projected view, as deck.gl's
 * `PathLayer` converts them on the main thread: three values for each position.
 */
export type ProjectedPaths = PathPositions & {
  /** The signature of the projection of the positions. */
  projection: string;
};

/** A row of a `GeoJsonLayer` path sublayer: a line string, or a polygon ring as a line string. */
type PathRow = {geometry: {coordinates: unknown}};

/**
 * The rows of a path sublayer with the worker's projected positions, as binary data for
 * `PathLayer`. The layer normalizes the paths itself, so open and closed paths are drawn as on
 * the main thread. Accessors and picking read the rows themselves.
 */
export type PathPositionData<RowT> = RowT[] & {
  startIndices: Uint32Array;
  attributes: {getPath: {value: Float64Array; size: 3}};
};

/** The values of each position: x, y and z, as `PathLayer` reads `XYZ` positions. */
const POSITION_SIZE = 3;

/** Whether a value is an array of positions. */
function isPositions(value: unknown): value is number[][] {
  return Array.isArray(value) && value.every(position => Array.isArray(position));
}

/**
 * The lines and rings of the features of a tile that path sublayers draw: of the features in
 * `sourceLayers`, or of all features when it is null, each line of a `LineString` or
 * `MultiLineString`, and each ring of a `Polygon` or `MultiPolygon`. These are the arrays that
 * `GeoJsonLayer` gives its line rows and polygon outline rows as `geometry.coordinates`.
 */
export function getTilePaths(
  features: readonly any[],
  sourceLayers: ReadonlySet<string> | null
): number[][][] {
  const paths: number[][][] = [];
  const add = (path: unknown) => {
    if (isPositions(path)) {
      paths.push(path);
    }
  };
  for (const feature of features) {
    if (sourceLayers && !sourceLayers.has(feature?.properties?.layerName)) {
      continue;
    }
    const {type, coordinates} = feature?.geometry ?? {};
    if (!Array.isArray(coordinates)) {
      continue;
    }
    if (type === 'LineString') {
      add(coordinates);
    } else if (type === 'MultiLineString' || type === 'Polygon') {
      coordinates.forEach(add);
    } else if (type === 'MultiPolygon') {
      for (const polygon of coordinates) {
        if (Array.isArray(polygon)) {
          polygon.forEach(add);
        }
      }
    }
  }
  return paths;
}

/**
 * The positions of `paths`, flat, to send to the worker. A coordinate that is not a number is 0,
 * as deck.gl's `normalizePath` reads it.
 */
export function flattenPaths(paths: readonly number[][][]): PathPositions {
  let count = 0;
  for (const path of paths) {
    count += path.length;
  }
  const positions = new Float64Array(count * POSITION_SIZE);
  const pathStarts = new Uint32Array(paths.length + 1);
  let index = 0;
  paths.forEach((path, pathIndex) => {
    for (const point of path) {
      positions[index++] = point?.[0] || 0;
      positions[index++] = point?.[1] || 0;
      positions[index++] = point?.[2] || 0;
    }
    pathStarts[pathIndex + 1] = index / POSITION_SIZE;
  });
  return {positions, pathStarts};
}

/**
 * Converts longitude/latitude paths to a projection, as deck.gl's `PathLayer` converts each
 * position on the main thread in a projected view: the layer's identity model matrix and zero
 * coordinate origin, then the view's `preproject`. Runs in the projected worker, or in tests.
 */
export function projectPaths(
  {positions, pathStarts}: PathPositions,
  converter: FillConverter,
  projection: string
): ProjectedPaths {
  const projected = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += POSITION_SIZE) {
    // An identity matrix and a zero origin give `x + 0`: -0 becomes 0, as on the main thread.
    const position = converter.from(
      converter.normalize([positions[i] + 0, positions[i + 1] + 0, positions[i + 2] + 0])
    );
    projected[i] = position[0];
    projected[i + 1] = position[1];
    projected[i + 2] = position[2] ?? 0;
  }
  return {positions: projected, pathStarts, projection};
}

/** The worker's positions of a path: its table, and its index in the table. */
type ProjectedPathEntry = {paths: ProjectedPaths; index: number};

/** The worker's positions of each path, by the array of its positions. */
const projectedPaths = new WeakMap<object, ProjectedPathEntry>();

/**
 * Keeps the worker's positions of `paths`, in the order `flattenPaths` was given them, for the
 * path sublayers that draw them (see `getPathPositionData`).
 */
export function setProjectedPaths(paths: readonly number[][][], projected: ProjectedPaths): void {
  paths.forEach((path, index) => {
    projectedPaths.set(path, {paths: projected, index});
  });
}

/**
 * The rows of a path sublayer as binary data with the worker's positions in `projection`, in the
 * order of the rows, or null if a row has no positions from the worker in that projection: its
 * tile was loaded for another view, or no worker could start. A row without positions also
 * leaves the rows to the main thread: deck.gl's binary paths cannot start with an empty path.
 */
export function getPathPositionData<RowT extends PathRow>(
  rows: readonly RowT[],
  projection: string
): PathPositionData<RowT> | null {
  if (rows.length === 0) {
    return null;
  }
  const entries: ProjectedPathEntry[] = [];
  let count = 0;
  for (const row of rows) {
    const coordinates = row.geometry?.coordinates;
    const entry =
      coordinates && typeof coordinates === 'object' ? projectedPaths.get(coordinates) : undefined;
    if (!entry || entry.paths.projection !== projection) {
      return null;
    }
    const {pathStarts} = entry.paths;
    const length = pathStarts[entry.index + 1] - pathStarts[entry.index];
    if (length === 0) {
      return null;
    }
    count += length;
    entries.push(entry);
  }
  const positions = new Float64Array(count * POSITION_SIZE);
  const startIndices = new Uint32Array(rows.length + 1);
  let position = 0;
  entries.forEach(({paths, index}, row) => {
    const start = paths.pathStarts[index] * POSITION_SIZE;
    const end = paths.pathStarts[index + 1] * POSITION_SIZE;
    positions.set(paths.positions.subarray(start, end), position);
    position += end - start;
    startIndices[row + 1] = position / POSITION_SIZE;
  });
  const data = rows.slice() as PathPositionData<RowT>;
  data.startIndices = startIndices;
  data.attributes = {getPath: {value: positions, size: POSITION_SIZE}};
  return data;
}
