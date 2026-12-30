// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from './projected-viewport';

// The polygons of a tile go on past its edges, in a buffer that covers a part of the next tiles. A tile
// draws all of an extrusion that it has, if nothing cuts its geometry at the edges.
//
// A server ends the polygons where the buffer ends, and closes their rings along this line. For a polygon
// with a bay, this makes a wall across the bay. So these functions leave out the same parts as MapLibre
// GL JS does (`isEntirelyOutside` and `isBoundaryEdge`). The tile whose area has them draws them.
//
// Across a bay, two sides of the roof are on the line. On a globe, the vertices along these sides are not at
// the same places, so there are thin triangles between the sides, upright on the sphere.

/** The edges of a tile, in the coordinates of its polygons. */
export type TileBox = readonly [minX: number, minY: number, maxX: number, maxY: number];

/**
 * The edges of a tile on a globe, as `[west, south, east, north]`. They are equal to the longitudes and
 * latitudes that `getTileFeaturesInLngLat` gives to positions on them. The first and the last row of
 * tiles go on to the poles.
 */
export function getTileBoxInLngLat([x, y, z]: readonly [x: number, y: number, z: number]): TileBox {
  const scale = 2 ** z;
  const getCorner = (column: number, row: number) =>
    mercatorWorldToLngLat([
      (MERCATOR_WORLD_SIZE * column) / scale,
      MERCATOR_WORLD_SIZE * (1 - row / scale)
    ]);
  const [west, north] = getCorner(x, y);
  const [east, south] = getCorner(x + 1, y + 1);
  return [west, y === scale - 1 ? -Infinity : south, east, y === 0 ? Infinity : north];
}

/** An array or a typed array that a function changes. */
type MutableArrayLike<T> = {readonly length: number; [index: number]: T};

/** A row of a `GeoJsonLayer` sublayer that draws one polygon. */
type PolygonRow = {geometry: {coordinates: number[][][]}};

/** Whether a ring is completely past one edge of a tile. `isEvery` applies a test to all its vertices. */
function isPastEdge(
  isEvery: (test: (x: number, y: number) => boolean) => boolean,
  [minX, minY, maxX, maxY]: TileBox
): boolean {
  return (
    isEvery(x => x < minX) ||
    isEvery(x => x > maxX) ||
    isEvery((_, y) => y < minY) ||
    isEvery((_, y) => y > maxY)
  );
}

/** The rows of the extrusions of a tile, without the polygons that are completely past one of its edges. */
export function getExtrusionRowsInTile<T extends PolygonRow>(rows: T[], tileBox: TileBox): T[] {
  return rows.filter(({geometry: {coordinates: [ring]}}) =>
    !isPastEdge(test => ring.every(([x, y]) => test(x, y)), tileBox)
  );
}

/**
 * Whether vertices are on a line where the polygons of a tile were cut: outside the tile, and parallel to
 * one of its edges. `positions` has x, y and the height of each vertex.
 */
function isOnCutLine(
  positions: ArrayLike<number>,
  [minX, minY, maxX, maxY]: TileBox,
  first: number,
  second: number,
  third = second
): boolean {
  const x = positions[first * 3];
  const y = positions[first * 3 + 1];
  return (
    ((x < minX || x > maxX) && positions[second * 3] === x && positions[third * 3] === x) ||
    ((y < minY || y > maxY) && positions[second * 3 + 1] === y && positions[third * 3 + 1] === y)
  );
}

/**
 * Hides the walls of the extrusions of a tile where its polygons were cut, and those of the holes that are
 * completely past one of its edges. A vertex has no wall to the next one if its `vertexValid` is 0.
 */
export function hideCutWalls(
  positions: ArrayLike<number>,
  vertexValid: MutableArrayLike<number>,
  tileBox: TileBox
): void {
  let start = 0;
  for (let end = 0; end < vertexValid.length; end++) {
    if (vertexValid[end]) {
      continue;
    }
    // The end of a ring, or of a part of a ring that deck.gl cuts on a globe. Only a ring is closed.
    const isRing = [0, 1].every(axis => positions[start * 3 + axis] === positions[end * 3 + axis]);
    const isEvery = (test: (x: number, y: number) => boolean) => {
      let index = start;
      while (index < end && test(positions[index * 3], positions[index * 3 + 1])) {
        index++;
      }
      return index === end;
    };
    const isHoleOutside = isRing && isPastEdge(isEvery, tileBox);
    for (let index = start; index < end; index++) {
      if (isHoleOutside || isOnCutLine(positions, tileBox, index, index + 1)) {
        vertexValid[index] = 0;
      }
    }
    start = end + 1;
  }
}

/**
 * Hides the triangles of the roofs of a tile that are completely on a line where its polygons were cut.
 * `indices` has three vertices for each triangle. A triangle with one vertex, three times, does not draw.
 */
export function hideCutRoofs(
  positions: ArrayLike<number>,
  indices: MutableArrayLike<number>,
  tileBox: TileBox
): void {
  for (let index = 0; index < indices.length; index += 3) {
    if (isOnCutLine(positions, tileBox, indices[index], indices[index + 1], indices[index + 2])) {
      indices[index + 1] = indices[index];
      indices[index + 2] = indices[index];
    }
  }
}
