// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import earcut from 'earcut';
import {modifyPolygonWindingDirection} from '@math.gl/geometry/polygon';
import {getFillRings} from './fill-rings';

/**
 * The projection of a projected view (deck.gl's `_CustomProjectionView`), for the worker. In such
 * a view a fill draws the densified longitude/latitude rings of `getTileFeaturesInLngLat`, which
 * deck.gl converts to the view's coordinate reference system and triangulates there.
 */
export type FillProjection = {
  /** The signature of the view's coordinate reference system, which math.gl resolves. */
  crs: string;
  /** deck.gl's common units for each unit of the system (the viewport's `unitsPerWorldUnit`). */
  unitsPerWorldUnit: number[];
};

/** What the worker uses of the math.gl converter between longitude/latitude and a projection. */
export type FillConverter = {
  /** Converts longitude/latitude to the projection. */
  from: (position: number[]) => number[];
  /** Converts the projection to longitude/latitude. */
  to: (position: number[]) => number[];
  /** Brings longitude/latitude into the range that `from` takes. */
  normalize: (position: number[]) => number[];
};

/**
 * The polygons of a tile's fills, flat, for the worker that triangulates them (see
 * `triangulateFillPolygons`). Polygon `p` has the rings `polygonStarts[p]` to
 * `polygonStarts[p + 1]`, and ring `r` has the positions `ringStarts[r]` to `ringStarts[r + 1]`.
 */
export type FillPolygons = {
  /** The x and y of each position of each ring, as the tile's features have them. */
  positions: Float64Array;
  /** The first position of each ring, and the number of positions at the end. */
  ringStarts: Uint32Array;
  /** The first ring of each polygon, and the number of rings at the end. */
  polygonStarts: Uint32Array;
  /**
   * In a projected view, its projection: the positions are longitude/latitude, and the triangles
   * have positions in the projection. Else the positions are tile-local.
   */
  projection?: FillProjection;
};

/**
 * The triangles of the polygons of `FillPolygons`, as deck.gl's `SolidPolygonLayer` makes them on
 * the main thread: the positions of polygon `p` are `vertexStarts[p]` to `vertexStarts[p + 1]`,
 * and its triangles are `indexStarts[p]` to `indexStarts[p + 1]` of `indices`, which count from
 * the polygon's first position.
 */
export type FillTriangles = {
  /** The x and y of each position, with closed rings, the outer ring clockwise. */
  positions: Float64Array;
  vertexStarts: Uint32Array;
  /** The corners of each triangle, as indices into the positions of their polygon. */
  indices: Uint32Array;
  indexStarts: Uint32Array;
  /** The signature of the projection of the positions, or none for tile-local positions. */
  projection?: string;
};

/** A row of a `GeoJsonLayer` polygon sublayer. */
type PolygonRow = {geometry: {coordinates: unknown}};

/**
 * The rows of a fill sublayer with the triangles of the worker, as binary data for
 * `SolidPolygonLayer` with `_normalize: false`. Accessors and picking read the rows themselves.
 */
export type FillPolygonData<RowT> = RowT[] & {
  startIndices: Uint32Array;
  attributes: {getPolygon: {value: Float64Array; size: 2}; indices: Uint32Array};
};

/** The winding that deck.gl gives an outer ring, and a hole (see its `Polygon.normalize`). */
const OUTER_WINDING = 'clockwise';
const HOLE_WINDING = 'counter-clockwise';

/** Whether a value is an array of polygon rings. */
function isRings(value: unknown): value is number[][][] {
  return Array.isArray(value) && value.every(ring => Array.isArray(ring));
}

/**
 * The polygons of a feature that fills draw: each polygon of a `Polygon` or `MultiPolygon`
 * geometry. These are the arrays that `GeoJsonLayer` gives its polygon rows as
 * `geometry.coordinates`.
 */
export function getFeatureFillPolygons(feature: any): number[][][][] {
  const geometry = feature?.geometry;
  if (geometry?.type === 'Polygon' && isRings(geometry.coordinates)) {
    return [geometry.coordinates];
  }
  if (geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) {
    return geometry.coordinates.filter(isRings);
  }
  return [];
}

/**
 * The polygons of the features of a tile that fills draw: of the features in `sourceLayers`, or of
 * all features when it is null (see `getFeatureFillPolygons`).
 */
export function getTileFillPolygons(
  features: readonly any[],
  sourceLayers: ReadonlySet<string> | null
): number[][][][] {
  const polygons: number[][][][] = [];
  for (const feature of features) {
    if (sourceLayers && !sourceLayers.has(feature?.properties?.layerName)) {
      continue;
    }
    polygons.push(...getFeatureFillPolygons(feature));
  }
  return polygons;
}

/**
 * The rings of `polygons` that their fills triangulate (see `getFillRings`), flat, to send to the
 * worker. A coordinate that is not a number is 0, as deck.gl reads it.
 */
export function flattenFillPolygons(polygons: readonly number[][][][]): FillPolygons {
  let ringCount = 0;
  let positionCount = 0;
  const fillPolygons = polygons.map(polygon => {
    const rings = getFillRings(polygon);
    ringCount += rings.length;
    for (const ring of rings) {
      positionCount += ring.length;
    }
    return rings;
  });
  const positions = new Float64Array(positionCount * 2);
  const ringStarts = new Uint32Array(ringCount + 1);
  const polygonStarts = new Uint32Array(polygons.length + 1);
  let ringIndex = 0;
  let position = 0;
  fillPolygons.forEach((rings, polygonIndex) => {
    for (const ring of rings) {
      ringStarts[ringIndex++] = position / 2;
      for (const point of ring) {
        positions[position++] = point?.[0] || 0;
        positions[position++] = point?.[1] || 0;
      }
    }
    polygonStarts[polygonIndex + 1] = ringIndex;
  });
  ringStarts[ringIndex] = position / 2;
  return {positions, ringStarts, polygonStarts};
}

/** A growable list of numbers, which keeps its storage between polygons. */
class NumberList {
  values = new Float64Array(1024);
  length = 0;

  reserve(length: number): void {
    if (length > this.values.length) {
      const values = new Float64Array(Math.max(length, this.values.length * 2));
      values.set(this.values.subarray(0, this.length));
      this.values = values;
    }
  }
}

/**
 * Converts the closed longitude/latitude rings of a polygon to a projection, as deck.gl converts
 * each position of a layer on the CPU, and winds the rings again in the projection, as deck.gl's
 * `Polygon.normalize` does after the conversion.
 */
function projectRings(
  positions: Float64Array,
  ringEnds: readonly number[],
  converter: FillConverter
): Float64Array {
  const projected = new Float64Array(positions.length);
  for (let i = 0; i < positions.length; i += 2) {
    const position = converter.from(converter.normalize([positions[i], positions[i + 1], 0]));
    projected[i] = position[0];
    projected[i + 1] = position[1];
  }
  let start = 0;
  ringEnds.forEach((end, ring) => {
    modifyPolygonWindingDirection(projected, ring === 0 ? OUTER_WINDING : HOLE_WINDING, {
      start,
      end,
      size: 2,
      isClosed: true
    });
    start = end;
  });
  return projected;
}

/**
 * The positions in deck.gl's common space that it triangulates a projected polygon in: each
 * position converted back to longitude/latitude and to the projection again, then scaled, as
 * the viewport's `projectPosition` does with the projection as the source.
 */
function getCommonPositions(
  projected: Float64Array,
  converter: FillConverter,
  unitsPerWorldUnit: readonly number[]
): Float64Array {
  const common = new Float64Array(projected.length);
  for (let i = 0; i < projected.length; i += 2) {
    const lngLat = converter.to([projected[i], projected[i + 1]]);
    const position = converter.from(converter.normalize(lngLat));
    common[i] = position[0] * unitsPerWorldUnit[0];
    common[i + 1] = position[1] * unitsPerWorldUnit[1];
  }
  return common;
}

/**
 * Triangulates each polygon with earcut, as `SolidPolygonLayer` does on the main thread (deck.gl's
 * `Polygon.normalize` and `getSurfaceIndices`): each ring is closed, the outer ring is made
 * clockwise and each hole counterclockwise, and earcut triangulates the positions with the holes.
 * An empty ring is left out; a polygon without positions has no triangles.
 *
 * With a projection, the positions are longitude/latitude. They are converted with `converter`
 * and wound again, and earcut triangulates them in deck.gl's common space; the triangles have
 * the positions in the projection. Runs in the fill worker, or in tests.
 */
export function triangulateFillPolygons(
  {positions: input, ringStarts, polygonStarts, projection}: FillPolygons,
  converter?: FillConverter
): FillTriangles {
  if (projection && !converter) {
    throw new Error(`No converter for the projection ${projection.crs}`);
  }
  const polygonCount = polygonStarts.length - 1;
  const vertexStarts = new Uint32Array(polygonCount + 1);
  const indexStarts = new Uint32Array(polygonCount + 1);
  const output = new NumberList();
  output.reserve(input.length + (ringStarts.length - 1) * 2);
  const triangles: number[][] = [];
  let indexCount = 0;
  const scratch = new NumberList();
  for (let polygon = 0; polygon < polygonCount; polygon++) {
    scratch.length = 0;
    const holeIndices: number[] = [];
    for (let ring = polygonStarts[polygon]; ring < polygonStarts[polygon + 1]; ring++) {
      const start = ringStarts[ring] * 2;
      const end = ringStarts[ring + 1] * 2;
      if (end === start) {
        continue;
      }
      const closed = input[start] === input[end - 2] && input[start + 1] === input[end - 1];
      scratch.reserve(scratch.length + end - start + 2);
      const ringStart = scratch.length;
      if (ringStart > 0) {
        holeIndices.push(ringStart / 2);
      }
      scratch.values.set(input.subarray(start, end), ringStart);
      scratch.length += end - start;
      if (!closed) {
        scratch.values[scratch.length++] = input[start];
        scratch.values[scratch.length++] = input[start + 1];
      }
      modifyPolygonWindingDirection(
        scratch.values,
        ringStart === 0 ? OUTER_WINDING : HOLE_WINDING,
        {start: ringStart, end: scratch.length, size: 2, isClosed: true}
      );
    }
    let positions: Float64Array = scratch.values.subarray(0, scratch.length);
    let earcutPositions: Float64Array = positions;
    if (projection && converter && positions.length > 0) {
      const ringEnds = [...holeIndices.map(index => index * 2), positions.length];
      positions = projectRings(positions, ringEnds, converter);
      earcutPositions = getCommonPositions(positions, converter, projection.unitsPerWorldUnit);
    }
    const indices = positions.length > 0 ? earcut(earcutPositions, holeIndices, 2) : [];
    triangles.push(indices);
    indexCount += indices.length;
    indexStarts[polygon + 1] = indexCount;
    output.reserve(output.length + positions.length);
    output.values.set(positions, output.length);
    output.length += positions.length;
    vertexStarts[polygon + 1] = output.length / 2;
  }
  const indices = new Uint32Array(indexCount);
  let offset = 0;
  for (const polygonIndices of triangles) {
    indices.set(polygonIndices, offset);
    offset += polygonIndices.length;
  }
  return {
    positions: output.values.slice(0, output.length),
    vertexStarts,
    indices,
    indexStarts,
    ...(projection ? {projection: projection.crs} : {})
  };
}

/** The worker's triangles of a polygon: its table, and its index in the table. */
type FillTrianglesEntry = {triangles: FillTriangles; index: number};

/** The worker's triangles of each polygon, by the array of its rings. */
const fillTriangles = new WeakMap<object, FillTrianglesEntry>();

/**
 * Keeps the worker's triangles of `polygons`, in the order `flattenFillPolygons` was given them,
 * for the fill sublayers that draw them (see `getFillPolygonData`). The triangles of `polygons[i]`
 * are those of polygon `start + i` of `triangles`.
 */
export function setFillTriangles(
  polygons: readonly number[][][][],
  triangles: FillTriangles,
  start = 0
): void {
  polygons.forEach((polygon, index) => {
    fillTriangles.set(polygon, {triangles, index: start + index});
  });
}

/**
 * The rows of a fill sublayer as binary data with the worker's triangles, in the order of the rows
 * (the filtered features in their `fill-sort-key` order), or null if a row has no triangles from
 * the worker for `projection` (the signature of a projected view's projection, or null for
 * tile-local positions): its tile was triangulated for another view, or no worker could start.
 * The rows stay the data objects, so that accessors and picking get the same rows as on the
 * main-thread path.
 */
export function getFillPolygonData<RowT extends PolygonRow>(
  rows: readonly RowT[],
  projection: string | null = null
): FillPolygonData<RowT> | null {
  if (rows.length === 0) {
    return null;
  }
  const entries: FillTrianglesEntry[] = [];
  let vertexCount = 0;
  let indexCount = 0;
  for (const row of rows) {
    const coordinates = row.geometry?.coordinates;
    const entry =
      coordinates && typeof coordinates === 'object' ? fillTriangles.get(coordinates) : undefined;
    if (!entry || (entry.triangles.projection ?? null) !== projection) {
      return null;
    }
    const {vertexStarts, indexStarts} = entry.triangles;
    vertexCount += vertexStarts[entry.index + 1] - vertexStarts[entry.index];
    indexCount += indexStarts[entry.index + 1] - indexStarts[entry.index];
    entries.push(entry);
  }
  const positions = new Float64Array(vertexCount * 2);
  const indices = new Uint32Array(indexCount);
  const startIndices = new Uint32Array(rows.length + 1);
  let vertex = 0;
  let index = 0;
  entries.forEach(({triangles, index: polygon}, row) => {
    const vertexStart = triangles.vertexStarts[polygon];
    const vertexEnd = triangles.vertexStarts[polygon + 1];
    positions.set(triangles.positions.subarray(vertexStart * 2, vertexEnd * 2), vertex * 2);
    for (let i = triangles.indexStarts[polygon]; i < triangles.indexStarts[polygon + 1]; i++) {
      indices[index++] = triangles.indices[i] + vertex;
    }
    vertex += vertexEnd - vertexStart;
    startIndices[row + 1] = vertex;
  });
  const data = rows.slice() as FillPolygonData<RowT>;
  data.startIndices = startIndices;
  data.attributes = {getPolygon: {value: positions, size: 2}, indices};
  return data;
}

/** The polygon rings that raised rings were made from (see `setRaisedPolygonSource`). */
const raisedPolygonSources = new WeakMap<object, object>();

/**
 * Records that `raised` holds the rings of `source` at another height, so that an extrusion of
 * `raised` can draw the worker's triangles of `source`.
 */
export function setRaisedPolygonSource(raised: object, source: object): void {
  raisedPolygonSources.set(raised, source);
}

/** A polygon as `SolidPolygonLayer` takes it with `_normalize: false`. */
type ExtrusionPolygon = {positions: Float64Array; holeIndices?: number[]};

/**
 * The rows of an extrusion sublayer with the triangles of the worker. The positions come from
 * `getPolygon`, not from a binary attribute as for a flat fill: deck.gl needs the hole indices of
 * each polygon, or it draws a wall from the end of one ring to the start of the next.
 */
export type ExtrusionPolygonData<RowT> = {
  data: RowT[] & {attributes: {indices: Uint32Array}};
  getPolygon: (row: RowT) => ExtrusionPolygon;
};

/**
 * The start of each hole in the worker's positions of a polygon, in vertices. The worker leaves
 * out empty rings and closes open ones (see `triangulateFillPolygons`).
 * @returns null if the rings do not have `vertexCount` positions
 */
function getHoleStarts(rings: readonly number[][][], vertexCount: number): number[] | null {
  const starts: number[] = [];
  let vertex = 0;
  for (const ring of rings) {
    if (ring.length === 0) {
      continue;
    }
    if (vertex > 0) {
      starts.push(vertex);
    }
    const first = ring[0];
    const last = ring[ring.length - 1];
    const closed =
      (first?.[0] || 0) === (last?.[0] || 0) && (first?.[1] || 0) === (last?.[1] || 0);
    vertex += ring.length + (closed ? 0 : 1);
  }
  return vertex === vertexCount ? starts : null;
}

/**
 * The rows of an extrusion sublayer with the worker's triangles for `projection`, or null if a row
 * has none (see `getFillPolygonData`). Each polygon lies at the height of its first position,
 * which `projectHeight` converts to the projection.
 */
export function getExtrusionPolygonData<RowT extends PolygonRow>(
  rows: readonly RowT[],
  projection: string,
  projectHeight: (position: number[]) => number
): ExtrusionPolygonData<RowT> | null {
  if (rows.length === 0) {
    return null;
  }
  const polygons = new Map<RowT, ExtrusionPolygon>();
  const parts: {triangles: FillTriangles; index: number; firstVertex: number}[] = [];
  let vertex = 0;
  let indexCount = 0;
  for (const row of rows) {
    const coordinates = row.geometry?.coordinates;
    if (!isRings(coordinates)) {
      return null;
    }
    const entry = fillTriangles.get(raisedPolygonSources.get(coordinates) ?? coordinates);
    if (!entry || entry.triangles.projection !== projection) {
      return null;
    }
    const {triangles, index} = entry;
    const start = triangles.vertexStarts[index];
    const vertexCount = triangles.vertexStarts[index + 1] - start;
    const rings = getFillRings(coordinates);
    const holeStarts = getHoleStarts(rings, vertexCount);
    if (!holeStarts) {
      return null;
    }
    const first = rings.find(ring => ring.length > 0)?.[0];
    const height = first?.[2] ? projectHeight(first) : 0;
    const positions = new Float64Array(vertexCount * 3);
    for (let i = 0; i < vertexCount; i++) {
      positions[i * 3] = triangles.positions[(start + i) * 2];
      positions[i * 3 + 1] = triangles.positions[(start + i) * 2 + 1];
      positions[i * 3 + 2] = height;
    }
    polygons.set(
      row,
      holeStarts.length > 0
        ? {positions, holeIndices: holeStarts.map(hole => hole * 3)}
        : {positions}
    );
    parts.push({triangles, index, firstVertex: vertex});
    vertex += vertexCount;
    indexCount += triangles.indexStarts[index + 1] - triangles.indexStarts[index];
  }
  const indices = new Uint32Array(indexCount);
  let offset = 0;
  for (const {triangles, index, firstVertex} of parts) {
    for (let i = triangles.indexStarts[index]; i < triangles.indexStarts[index + 1]; i++) {
      indices[offset++] = triangles.indices[i] + firstVertex;
    }
  }
  const data = rows.slice() as ExtrusionPolygonData<RowT>['data'];
  data.attributes = {indices};
  return {data, getPolygon: row => polygons.get(row)!};
}
