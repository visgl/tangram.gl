// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getLastVertex, setLastVertex} from './ring-vertices';

/** The cosine of the turn above which MapLibre GL JS adds vertices to a line (`line_bucket.ts`). */
const SHARP_TURN_COSINE = Math.cos((75 * Math.PI) / 180);
/** Their distance from the corner, in pixels at the integer zoom (`SHARP_CORNER_OFFSET`). */
const SHARP_CORNER_PIXELS = 15;
/**
 * How many pixels wider a line counts for that distance. Where a segment ends just behind the inner
 * corner of a join, `PathLayer` draws a very thin triangle there, and its test of round joins then
 * makes pixels inside the line transparent.
 */
const REACH_MARGIN = 4;
/**
 * In a tile that is drawn at more than 2 to this power times its size, MapLibre adds the vertices at the corner
 * itself.
 */
const MAX_OVERZOOM = 4;
const TILE_PIXELS = 512;

/** A row of a path sublayer of `GeoJsonLayer`, with the feature that it draws. */
type PathRow = {
  geometry: {coordinates: number[][]};
  __source?: {object: any};
  distanceShifts?: DistanceShift[];
};

/**
 * How much farther along the line an added vertex of a line with an offset counts (see `addCornerVertices`):
 * a share of the length of a segment, the one between the vertex and its corner.
 */
export type DistanceShift = {vertex: number; segment: number; share: number};

export type CornerOptions = {
  /** The size of a pixel in the units of the path (see `getPathPixelSize`). */
  pixelSize: number;
  /** Whether the path has longitudes and latitudes. */
  isGeographic: boolean;
  /** How far the line of a feature reaches from its path, in pixels at the integer zoom. */
  getReach: number | ((feature: any) => number);
  /** The `line-offset` of a feature, in pixels at the integer zoom. Default 0. */
  getOffset?: number | ((feature: any) => number);
};

/**
 * How far from a sharp corner a line gets its vertices, in pixels at the integer zoom, or 0 where it
 * gets none.
 */
export function getCornerPixels(tileZoom: number, zoom: number): number {
  return Math.floor(zoom) - tileZoom > MAX_OVERZOOM ? 0 : SHARP_CORNER_PIXELS;
}

/**
 * The size of a pixel at the integer zoom in the units of a tile's paths: tile widths, or degrees
 * of longitude. It is 0 where a line gets no vertices near its corners.
 */
export function getPathPixelSize(tileZoom: number, zoom: number, isGeographic: boolean): number {
  if (getCornerPixels(tileZoom, zoom) === 0) {
    return 0;
  }
  const overscaling = 2 ** Math.max(Math.floor(zoom) - tileZoom, 0);
  return (isGeographic ? 360 / 2 ** tileZoom : 1) / (TILE_PIXELS * overscaling);
}

/**
 * Adds a vertex before and after each sharp corner of a path, as MapLibre GL JS does. At a join, a
 * `line-gradient` and a `line-pattern` run along the line of the join and not across the stroke
 * (see `lineSegmentPositionPlugin`). With these vertices they are slanted only near the corner, and
 * not along the whole segment. MapLibre puts them 15 pixels from the corner. Where the inner corner
 * of the drawn line is farther away, they are at that distance: a segment that ends nearer would
 * draw over the join.
 *
 * With a `line-offset`, the corner of the drawn line is before or behind the corner of the path. MapLibre
 * moves the added vertices with it, but they keep their distance along the line. Here, they stay behind the
 * inner corner, and `distanceShifts` has the difference: the drawn line then has the same values.
 *
 * Rows without a sharp corner stay the same, and so do `previousRows`, the last result for the same
 * features, whose vertices do not move: deck.gl makes the buffers of new rows again.
 */
export function addCornerVertices<RowT extends PathRow>(
  rows: RowT[],
  options: CornerOptions,
  previousRows?: RowT[]
): RowT[] {
  const {pixelSize, getReach, getOffset = 0} = options;
  if (!(pixelSize > 0)) {
    return rows;
  }
  const result = rows.map((row, index) => {
    const path = row.geometry.coordinates;
    const [reach, offset] = [getReach, getOffset].map(value =>
      typeof value === 'function' ? value(row.__source?.object ?? row) : value
    );
    const {coordinates, shifts} = addPathCorners(path, reach, offset, options);
    if (coordinates === path) {
      return row;
    }
    const previous = previousRows?.[index];
    return previous &&
      previous.__source === row.__source &&
      isSamePath(previous.geometry.coordinates, coordinates) &&
      isSameShifts(previous.distanceShifts, shifts)
      ? previous
      : {...row, geometry: {...row.geometry, coordinates}, ...(shifts && {distanceShifts: shifts})};
  });
  const isResult = (other?: RowT[]) =>
    other?.length === result.length && result.every((row, index) => row === other[index]);
  return [rows, previousRows].find(isResult) ?? result;
}

function isSamePoint(a: number[], b: number[]): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function isSamePath(a: number[][], b: number[][]): boolean {
  return a.length === b.length && a.every((point, index) => isSamePoint(point, b[index]));
}

function isSameShifts(a: DistanceShift[] = [], b: DistanceShift[] = []): boolean {
  return a.length === b.length && a.every(({share}, index) => share === b[index].share);
}

function addPathCorners(
  path: number[][],
  reach: number,
  offset: number,
  {pixelSize, isGeographic}: CornerOptions
): {coordinates: number[][]; shifts?: DistanceShift[]} {
  // A repeated point would hide a corner.
  const isRepeated = (point: number[], index: number) => index > 0 && isSamePoint(point, path[index - 1]);
  const vertices = path.some(isRepeated)
    ? path.filter((point, index) => !isRepeated(point, index))
    : path;
  const last = vertices.length - 1;
  if (last < 2) {
    return {coordinates: path};
  }
  const isClosed = isSamePoint(vertices[0], vertices[last]);
  const points: number[][] = [];
  const shifts: DistanceShift[] = [];
  // How much farther from the last corner the offset puts the vertex after it.
  let moved = 0;
  for (let index = 0; index <= last; index++) {
    const corner = vertices[index];
    const before = vertices[index - 1] ?? (isClosed ? vertices[last - 1] : undefined);
    const after = vertices[index + 1] ?? (isClosed ? vertices[1] : undefined);
    const turn = before && after ? getSharpTurnSlope(before, corner, after, isGeographic) : 0;
    const slope = Math.abs(turn);
    // How far the offset moves the corner into both segments: at the right of the line, it does in a turn to
    // the right.
    const shift = offset * turn;
    const reachDistance = (reach + REACH_MARGIN) * slope * pixelSize;
    const options = {
      reachDistance,
      minDistance: Math.max(SHARP_CORNER_PIXELS * pixelSize, reachDistance),
      distance: Math.max((SHARP_CORNER_PIXELS + shift) * pixelSize, reachDistance)
    };
    if (slope > 0 && index > 0) {
      // From the vertex after the corner before, as MapLibre measures the segment.
      const vertex = getCornerVertex(corner, points[points.length - 1], options, isGeographic, moved);
      if (vertex) {
        points.push(vertex.point);
        const segment = points.length - 1;
        shifts.push({vertex: segment, segment, share: (shift * pixelSize) / vertex.distance});
      }
    }
    points.push(corner);
    moved = 0;
    if (slope > 0 && index < last) {
      const vertex = getCornerVertex(corner, after!, options, isGeographic);
      if (vertex) {
        points.push(vertex.point);
        const segment = points.length - 2;
        shifts.push({vertex: segment + 1, segment, share: (-shift * pixelSize) / vertex.distance});
        moved = Math.max(vertex.distance - options.minDistance, 0);
      }
    }
  }
  if (points.length === vertices.length) {
    return {coordinates: path};
  }
  if (isClosed) {
    setLastVertex(points, getLastVertex(path));
  }
  return {coordinates: points, shifts: offset === 0 ? undefined : shifts};
}

/** The vector between two points. Longitude and latitude are scaled as in Web Mercator. */
function getDelta(from: number[], to: number[], isGeographic: boolean): [number, number] {
  const scale = isGeographic ? 1 / Math.cos((from[1] * Math.PI) / 180) : 1;
  return [to[0] - from[0], (to[1] - from[1]) * scale];
}

/** The tangent of half the turn at a corner, positive to the right, or 0 for a corner that is not sharp. */
function getSharpTurnSlope(
  before: number[],
  corner: number[],
  after: number[],
  isGeographic: boolean
): number {
  // The first vector points away from the corner, against the direction of the path.
  const [ax, ay] = getDelta(corner, before, isGeographic);
  const [bx, by] = getDelta(corner, after, isGeographic);
  const lengths = Math.hypot(ax, ay) * Math.hypot(bx, by);
  const cosine = -(ax * bx + ay * by);
  // The y of a tile points down, and latitudes point up.
  const sine = (ay * bx - ax * by) * (isGeographic ? -1 : 1);
  return cosine < SHARP_TURN_COSINE * lengths
    ? sine / Math.max(lengths + cosine, Number.MIN_VALUE)
    : 0;
}

/**
 * The vertex at a distance from a corner towards another point, if the segment has room for two at
 * `minDistance`, where they are without an offset. An offset can move them to the middle of the segment.
 */
function getCornerVertex(
  corner: number[],
  towards: number[],
  options: {distance: number; minDistance: number; reachDistance: number},
  isGeographic: boolean,
  moved = 0
): {point: number[]; distance: number} | null {
  const length = Math.hypot(...getDelta(corner, towards, isGeographic));
  if (length + moved <= 2 * options.minDistance || length <= 2 * options.reachDistance) {
    return null;
  }
  const distance = Math.min(options.distance, length / 2);
  const point = corner.map((value, axis) => value + ((towards[axis] - value) * distance) / length);
  return {point, distance};
}
