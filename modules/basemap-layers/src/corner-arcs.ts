// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The arcs of rounded corners, for the main thread and for the tile worker: without deck.gl.

export type TileIndex = {x: number; y: number; z: number};

/** The side of a tile in MapLibre's tile units, the integer grid that it puts vertices on. */
export const TILE_SIZE = 8192;
/** The mean radius of the Earth, in meters, that MapLibre measures distances with. */
const EARTH_RADIUS = 6371008.8;
/** The most that an arc replaces of an edge, at each of its two corners. */
const MAX_EDGE_SHARE = 0.2;
/** The cosine of the turn below which a corner stays: 5 degrees. */
const STRAIGHT_COS = Math.cos((5 * Math.PI) / 180);
/** The most that each segment of an arc turns. */
const ARC_STEP = Math.PI / 6;

/** A vertex on the tile grid, and its position in the coordinates of the polygon. */
type GridVertex = {x: number; y: number; position: number[]};

/** A place in tile units, x to the east and y to the south. */
export type Point = [number, number];

/** Converts positions of a polygon to tile units and back. */
export type TileGrid = {
  /** The place on the grid where MapLibre puts a vertex. */
  toTile: (position: number[]) => Point;
  fromTile: (x: number, y: number) => number[];
  /** The x where the world of a projected view starts and ends, or infinity outside the tile. */
  worldEdges: [number, number];
  /**
   * The y where the longitudes and latitudes of a tile at a pole end, or infinity. A buffer past it
   * has its edges there.
   */
  poleEdges?: [number, number];
};

/** The grid of positions from 0 to 1 across the tile. */
export const LOCAL_TILE_GRID: TileGrid = {
  toTile: ([x, y]) => [Math.round(x * TILE_SIZE), Math.round(y * TILE_SIZE)],
  fromTile: (x, y) => [x / TILE_SIZE, y / TILE_SIZE],
  worldEdges: [-Infinity, Infinity]
};

/** The tile units of `meters` at the center of a tile. */
export function getTileUnits(meters: number, tile: TileIndex): number {
  const size = 2 ** tile.z;
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - (2 * (tile.y + 0.5)) / size)));
  const circumference = 2 * Math.PI * EARTH_RADIUS * Math.cos(latitude);
  return (meters / circumference) * size * TILE_SIZE;
}

/**
 * Whether an edge, in tile units, runs along a line that the tile was cut at: outside the tile, or
 * at one of `worldEdges` or `poleEdges`. The polygon goes on in the next tile, where an arc would not meet it.
 */
export function isCutEdge(
  [x0, y0]: Point,
  [x1, y1]: Point,
  worldEdges: number[] = [],
  poleEdges: number[] = []
): boolean {
  return (
    (x0 === x1 && (x0 < 0 || x0 > TILE_SIZE || worldEdges.includes(x0))) ||
    (y0 === y1 && (y0 < 0 || y0 > TILE_SIZE || poleEdges.includes(y0)))
  );
}

/**
 * The arc that replaces a corner, in tile units: as many points as MapLibre draws, from the edge
 * before the corner to the edge after it. Null where the corner stays.
 */
function getArc(previous: Point, [x, y]: Point, next: Point, distance: number): Point[] | null {
  const lengthA = Math.hypot(previous[0] - x, previous[1] - y);
  const lengthB = Math.hypot(next[0] - x, next[1] - y);
  if (lengthA === 0 || lengthB === 0) {
    return null;
  }
  // The directions of both edges, away from the corner.
  const [ax, ay] = [(previous[0] - x) / lengthA, (previous[1] - y) / lengthA];
  const [bx, by] = [(next[0] - x) / lengthB, (next[1] - y) / lengthB];
  const cos = ax * bx + ay * by;
  // The ring goes straight on, or turns back.
  if (Math.abs(cos) > STRAIGHT_COS) {
    return null;
  }
  const length = Math.min(distance, lengthA * MAX_EDGE_SHARE, lengthB * MAX_EDGE_SHARE);
  // The arc touches both edges at `length` from the corner.
  const centerX = x + ((ax + bx) * length) / (1 + cos);
  const centerY = y + ((ay + by) * length) / (1 + cos);
  const [startX, startY] = [x + ax * length - centerX, y + ay * length - centerY];
  const [endX, endY] = [x + bx * length - centerX, y + by * length - centerY];
  const sweep = Math.atan2(startX * endY - startY * endX, startX * endX + startY * endY);
  // A rounding error must not add a segment at a multiple of the step.
  const count = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP - 1e-6));
  const arc: Point[] = [];
  for (let i = 0; i <= count; i++) {
    const cosine = Math.cos((sweep * i) / count);
    const sine = Math.sin((sweep * i) / count);
    arc.push([
      centerX + startX * cosine - startY * sine,
      centerY + startX * sine + startY * cosine
    ]);
  }
  return arc;
}

/** Rounds the corners of a ring, closed or open, by a distance in tile units. */
export function roundRing(
  ring: number[][],
  distance: number,
  {toTile, fromTile, worldEdges, poleEdges}: TileGrid
): number[][] {
  const corners = ring.map(toTile);
  const last = corners.length - 1;
  const isClosed =
    last > 0 && corners[0][0] === corners[last][0] && corners[0][1] === corners[last][1];
  const count = isClosed ? last : corners.length;
  if (count < 3) {
    return ring;
  }

  // As in MapLibre, each vertex is on the tile grid, and vertices at one place are one vertex. The
  // corners that stay keep their exact positions.
  const vertices: GridVertex[] = [];
  const addVertex = (x: number, y: number, corner: number[], isCorner: boolean) => {
    const gridX = Math.round(x);
    const gridY = Math.round(y);
    const previous = vertices[vertices.length - 1];
    if (previous?.x !== gridX || previous.y !== gridY) {
      const position = isCorner ? corner : fromTile(gridX, gridY);
      if (!isCorner && corner.length > 2) {
        position.push(...corner.slice(2));
      }
      vertices.push({x: gridX, y: gridY, position});
    }
  };
  let previous = corners[count - 1];
  for (let i = 0; i < count; i++) {
    const corner = corners[i];
    const next = corners[(i + 1) % count];
    const arc =
      isCutEdge(previous, corner, worldEdges, poleEdges) ||
      isCutEdge(corner, next, worldEdges, poleEdges)
        ? null
        : getArc(previous, corner, next, distance);
    if (arc) {
      for (const [x, y] of arc) {
        addVertex(x, y, ring[i], false);
      }
    } else {
      addVertex(corner[0], corner[1], ring[i], true);
    }
    previous = corner;
  }
  while (
    vertices.length > 1 &&
    vertices[0].x === vertices[vertices.length - 1].x &&
    vertices[0].y === vertices[vertices.length - 1].y
  ) {
    vertices.pop();
  }
  if (vertices.length < 3) {
    return ring;
  }
  const result = vertices.map(({position}) => position);
  if (isClosed) {
    result.push(result[0]);
  }
  return result;
}
