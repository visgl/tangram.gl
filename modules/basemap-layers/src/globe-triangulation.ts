// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl 10.0.0 triangulates the polygons of a globe on the sphere. Where a tile or a cell cuts a hole, a
// side of the hole is on a side of the outer ring. On the sphere this line is a curve, and a vertex of the
// hole can be outside the outer ring. The triangles then cover a part of the hole, or all of it. In
// longitude and latitude the line is straight. visgl/deck.gl#11912 corrects the same fault in deck.gl.

import earcut from 'earcut';

/** The largest difference between the areas of a polygon and of its triangles, as a share of the area. */
const AREA_TOLERANCE = 1e-6;
/** The largest area of a triangle on one straight line, as a share of the area of its polygon. */
const FLAT_TOLERANCE = 1e-9;

/** A polygon, or one cell of it: the coordinates of all rings, and where each hole starts in them. */
type FlatPolygon = ArrayLike<number> | {positions: ArrayLike<number>; holeIndices?: number[] | null};

/** The parts of deck.gl's `PolygonTesselator` that make the triangles of one polygon, or of one cell. */
type PolygonTesselator = {
  opts: {
    geocentric?: boolean;
    transform?: unknown;
    preproject?: (position: number[]) => number[];
  };
  positionSize: number;
  indexStarts: number[];
  attributes: {indices: Uint32Array | null};
  typedArrayManager: {allocate(array: unknown, count: number, options: {copy: boolean}): any};
  _updateIndices(
    polygon: FlatPolygon | null,
    context: {geometryIndex: number; vertexStart: number; indexStart: number}
  ): void;
};

/** Twice the area of a triangle of flat positions. It is positive if it is counter-clockwise. */
function getDoubleArea(values: ArrayLike<number>, size: number, a: number, b: number, c: number): number {
  const x = values[size * a];
  const y = values[size * a + 1];
  return (
    (values[size * b] - x) * (values[size * c + 1] - y) -
    (values[size * c] - x) * (values[size * b + 1] - y)
  );
}

/** Twice the area that triangles cover, one on the other or not. */
function getCoveredArea(values: ArrayLike<number>, size: number, indices: ArrayLike<number>): number {
  let area = 0;
  for (let index = 0; index < indices.length; index += 3) {
    area += Math.abs(getDoubleArea(values, size, indices[index], indices[index + 1], indices[index + 2]));
  }
  return area;
}

/** Twice the area of a ring. It is positive if the ring is counter-clockwise. */
function getRingArea(values: ArrayLike<number>, size: number, start: number, end: number): number {
  let area = 0;
  for (let index = start + 1; index < end - 1; index++) {
    area += getDoubleArea(values, size, start, index, index + 1);
  }
  return area;
}

/** Twice the area of a polygon without its holes. */
function getPolygonArea(values: ArrayLike<number>, size: number, ringStarts: number[]): number {
  return ringStarts.reduce((area, start, ringIndex) => {
    const end = ringStarts[ringIndex + 1] ?? values.length / size;
    const ringArea = Math.abs(getRingArea(values, size, start, end));
    return ringIndex ? area - ringArea : ringArea;
  }, 0);
}

/** Whether a triangle has its vertices on one straight line in longitude and latitude. */
function hasFlatTriangle(
  values: ArrayLike<number>,
  size: number,
  indices: ArrayLike<number>,
  polygonArea: number
): boolean {
  for (let index = 0; index < indices.length; index += 3) {
    const area = getDoubleArea(values, size, indices[index], indices[index + 1], indices[index + 2]);
    if (Math.abs(area) <= polygonArea * FLAT_TOLERANCE) return true;
  }
  return false;
}

/** Whether a vertex is on the straight line between two others, and not at one of its ends. */
function isBetween(
  values: ArrayLike<number>,
  size: number,
  vertex: number,
  start: number,
  end: number,
  flatArea: number
): boolean {
  if (Math.abs(getDoubleArea(values, size, start, vertex, end)) > flatArea) return false;
  const [x, y] = [values[size * vertex], values[size * vertex + 1]];
  const [startX, startY] = [values[size * start] - x, values[size * start + 1] - y];
  const [endX, endY] = [values[size * end] - x, values[size * end + 1] - y];
  return startX * endX + startY * endY < 0;
}

/**
 * Leaves out the triangles on one straight line. They have no area in longitude and latitude, but on the
 * sphere they are thin faces, also across a hole or a bay that a cut line crosses.
 *
 * On the sphere, the line is a curve. The triangles on its other side, also those of the next tile, can
 * have more vertices on it. So this function divides each triangle that has one of these vertices in a
 * side: the vertices of the triangles that it leaves out, and those that earcut does not use because they
 * are on a straight side of their ring.
 */
function removeFlatTriangles(
  values: ArrayLike<number>,
  size: number,
  indices: ArrayLike<number>,
  polygonArea: number
): number[] {
  const flatArea = polygonArea * FLAT_TOLERANCE;
  const result: number[] = [];
  const sideVertices = new Set<number>();
  for (let index = 0; index < indices.length; index += 3) {
    const [a, b, c] = [indices[index], indices[index + 1], indices[index + 2]];
    if (Math.abs(getDoubleArea(values, size, a, b, c)) > flatArea) {
      result.push(a, b, c);
    } else {
      sideVertices.add(a).add(b).add(c);
    }
  }
  const used = new Set(result);
  for (let vertex = 1; vertex < values.length / size - 1; vertex++) {
    if (!used.has(vertex) && isBetween(values, size, vertex, vertex - 1, vertex + 1, flatArea)) {
      sideVertices.add(vertex);
    }
  }
  for (const vertex of sideVertices) {
    const count = result.length;
    for (let index = 0; index < count; index++) {
      const next = index % 3 === 2 ? index - 2 : index + 1;
      if (isBetween(values, size, vertex, result[index], result[next], flatArea)) {
        const opposite = result[index % 3 === 0 ? index + 2 : index - 1];
        result.push(vertex, result[next], opposite);
        result[next] = vertex;
      }
    }
  }
  return result;
}

/**
 * Turns the triangles to the outside of the globe. In longitude and latitude, all triangles have the same
 * direction. On the sphere, a thin one can turn over along a curve. The others cover its place already, and
 * a strip next to it that is not wider than the distance between the curve and its straight line.
 */
function turnOutward(indices: number[], spherePositions: number[][]): number[] {
  const volumes: number[] = [];
  let total = 0;
  for (let index = 0; index < indices.length; index += 3) {
    const [a, b, c] = [0, 1, 2].map(corner => spherePositions[indices[index + corner]]);
    const volume =
      a[0] * (b[1] * c[2] - b[2] * c[1]) +
      a[1] * (b[2] * c[0] - b[0] * c[2]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]);
    volumes.push(volume);
    total += volume;
  }
  return volumes.flatMap((volume, triangle) => {
    if (volume * total < 0) return [];
    const [a, b, c] = indices.slice(triangle * 3, triangle * 3 + 3);
    return total < 0 ? [a, c, b] : [a, b, c];
  });
}

/**
 * Whether the triangles of deck.gl cover the polygon in the plane in which deck.gl made them. A thin polygon
 * can be correct there, although its triangles cross in longitude and latitude.
 */
function isCorrectOnSphere(
  spherePositions: number[][],
  ringStarts: number[],
  indices: ArrayLike<number>
): boolean {
  const planes = [[0, 1], [0, 2], [1, 2]].map(([first, second]) =>
    spherePositions.flatMap(position => [position[first], position[second]])
  );
  // As `getSurfaceIndices` of deck.gl, which reads all rings as one ring.
  const [xyArea, xzArea, yzArea] = planes.map(plane => Math.abs(getRingArea(plane, 2, 0, plane.length / 2)));
  const index = xyArea > xzArea && xyArea > yzArea ? 0 : xzArea > yzArea ? 1 : 2;
  const area = getPolygonArea(planes[index], 2, ringStarts);
  // On the sphere, a hole can be larger than the outer ring: then no triangles are correct there.
  return (
    area > 0 && Math.abs(getCoveredArea(planes[index], 2, indices) - area) <= area * AREA_TOLERANCE
  );
}

/**
 * The correct triangles of a polygon, or `null` if the triangles of deck.gl (`indices`) are correct. If only
 * flat triangles are wrong, the others stay. If not, all triangles are new, in longitude and latitude. `preproject` gives the position on the sphere.
 */
export function getCorrectedTriangles(
  polygon: FlatPolygon,
  size: number,
  indices: ArrayLike<number>,
  preproject: (position: number[]) => number[]
): number[] | null {
  const {positions: values, holeIndices} =
    'positions' in polygon ? polygon : {positions: polygon, holeIndices: null};
  const holeStarts = (holeIndices ?? []).map(index => index / size);
  const ringStarts = [0, ...holeStarts];
  const area = getPolygonArea(values, size, ringStarts);
  const error = Math.abs(getCoveredArea(values, size, indices) - area);
  let spherePositions: number[][] | undefined;
  if (error > area * AREA_TOLERANCE) {
    spherePositions = [];
    for (let index = 0; index < values.length; index += size) {
      const height = size > 2 ? values[index + 2] : 0;
      spherePositions.push([...preproject([values[index], values[index + 1], height])]);
    }
  }
  if (!spherePositions || isCorrectOnSphere(spherePositions, ringStarts, indices)) {
    return hasFlatTriangle(values, size, indices, area)
      ? removeFlatTriangles(values, size, indices, area)
      : null;
  }

  const corrected = earcut(values, holeStarts, size);
  // A polygon that crosses itself has no correct triangles.
  if (Math.abs(getCoveredArea(values, size, corrected) - area) >= error) return null;
  return turnOutward(removeFlatTriangles(values, size, corrected, area), spherePositions);
}

/** Makes a tesselator of deck.gl replace the wrong triangles of a globe (see `getCorrectedTriangles`). */
export function correctGlobeTriangles(tesselator: PolygonTesselator): void {
  const updateIndices = tesselator._updateIndices;
  tesselator._updateIndices = function (polygon, context) {
    updateIndices.call(this, polygon, context);
    const {geocentric, transform, preproject} = this.opts;
    const {indices} = this.attributes;
    // `transform` gives positions that are not in the coordinates of the data.
    if (!polygon || !indices || !geocentric || transform || !preproject) return;

    const {geometryIndex, vertexStart, indexStart} = context;
    const triangles = indices
      .subarray(indexStart, this.indexStarts[geometryIndex + 1])
      .map(vertex => vertex - vertexStart);
    const corrected = getCorrectedTriangles(polygon, this.positionSize, triangles, preproject);
    if (corrected) {
      const end = indexStart + corrected.length;
      const target = this.typedArrayManager.allocate(indices, end, {copy: true});
      corrected.forEach((vertex, index) => {
        target[indexStart + index] = vertex + vertexStart;
      });
      this.attributes.indices = target;
      this.indexStarts[geometryIndex + 1] = end;
    }
  };
}
