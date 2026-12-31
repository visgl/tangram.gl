// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FlatPositionProjector} from './flat-positions';
import {
  addVertices,
  createLngLatConverter,
  createVertexBudget,
  getUndividedRing,
  getWorldRange
} from './projected-tile-data';
import {MERCATOR_WORLD_SIZE, lngLatToMercatorWorld} from './projected-viewport';

type TileIndex = {x: number; y: number; z: number};

/**
 * How `fill-extrusion-rounded-corner-distance` or `fill-rounded-corner-distance` rounds the corners
 * of the polygons of a tile.
 */
export type CornerRounding = {
  /** The length of each edge at a corner that an arc replaces, in meters. */
  distance: number;
  /** The tile that the polygons were cut for. */
  tile: TileIndex;
  /** Whether the positions are longitudes and latitudes, and not from 0 to 1 across the tile. */
  isLngLat: boolean;
  /**
   * Whether the polygons are those of a projected view, which end at the antimeridian (see
   * `getTileFeaturesInLngLat`).
   */
  isProjected?: boolean;
};

/** The side of a tile in MapLibre's tile units, the integer grid that it puts vertices on. */
const TILE_SIZE = 8192;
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
type Point = [number, number];

/** Converts positions of a polygon to tile units and back. */
type TileGrid = {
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

function getTileGrid({tile, isLngLat, isProjected}: CornerRounding): TileGrid {
  const {min, max} = (isProjected && getWorldRange(tile)) || {min: -Infinity, max: Infinity};
  const toUnits = (value: number) => Math.round(value * TILE_SIZE);
  const worldEdges: [number, number] = [toUnits(min), toUnits(max)];
  if (!isLngLat) {
    return {
      toTile: ([x, y]) => [toUnits(x), toUnits(y)],
      fromTile: (x, y) => [x / TILE_SIZE, y / TILE_SIZE],
      worldEdges
    };
  }
  const scale = 2 ** tile.z / MERCATOR_WORLD_SIZE;
  const toLngLat = createLngLatConverter(tile);
  return {
    toTile: position => {
      const [x, y] = lngLatToMercatorWorld(position);
      return [toUnits(x * scale - tile.x), toUnits((MERCATOR_WORLD_SIZE - y) * scale - tile.y)];
    },
    fromTile: (x, y) => toLngLat([x / TILE_SIZE, y / TILE_SIZE]),
    worldEdges,
    poleEdges: [
      tile.y === 0 ? 0 : -Infinity,
      tile.y === 2 ** tile.z - 1 ? TILE_SIZE : Infinity
    ]
  };
}

/** The tile units of `meters` at the center of a tile. */
function getTileUnits(meters: number, tile: TileIndex): number {
  const [, latitude] = createLngLatConverter(tile)([0.5, 0.5]);
  const circumference = 2 * Math.PI * EARTH_RADIUS * Math.cos((latitude * Math.PI) / 180);
  return (meters / circumference) * 2 ** tile.z * TILE_SIZE;
}

/**
 * Whether an edge, in tile units, runs along a line that the tile was cut at: outside the tile, or
 * at one of `worldEdges` or `poleEdges`. The polygon goes on in the next tile, where an arc would not meet it.
 */
function isCutEdge(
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
function roundRing(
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

/**
 * The rings of a polygon with the corners rounded as MapLibre GL JS rounds those of `fill` and
 * `fill-extrusion` layers with a rounded corner distance: an arc of segments that
 * turn 30 degrees or less replaces the corner, over at most a fifth of each edge. Corners at an
 * edge that the tile was cut at stay sharp. `budget` is the count of vertices that the long edges
 * can still get in this polygon and the next ones, in a projected view and on a globe.
 */
export function roundPolygonCorners(
  rings: number[][][],
  rounding: CornerRounding,
  budget = createVertexBudget()
): number[][][] {
  const distance = getTileUnits(rounding.distance, rounding.tile);
  if (!(distance > 0)) {
    return rings;
  }
  const grid = getTileGrid(rounding);
  return rings.map(ring => {
    // An arc takes its share of a whole edge, as on a map, and not of a part between two vertices
    // that were added for the view.
    const undivided = getUndividedRing(ring);
    if (!undivided) {
      return roundRing(ring, distance, grid);
    }
    const tileGrid = getTileGrid({...rounding, isLngLat: false});
    const rounded = roundRing(undivided.ring, distance, tileGrid);
    return addVertices(rounded, undivided.maxStep, budget).map(createLngLatConverter(rounding.tile));
  });
}

/** Where the light needs the walls of a tile: on a plane, x to the east and y to the north. */
export type WallPlane = {
  project: FlatPositionProjector;
  /** Whether the edge between two places is one that the tile was cut at, and no wall. */
  isCut?: (start: number[], end: number[]) => boolean;
};

/** The plane of the tile grid, for the positions of the polygons that `rounding` rounds. */
export function getTileWallPlane(rounding: CornerRounding): WallPlane {
  const {toTile} = getTileGrid(rounding);
  return {
    project: (positions, index) => {
      const [x, y] = toTile([positions[index * 3], positions[index * 3 + 1]]);
      return [x, -y];
    },
    isCut: ([x0, y0], [x1, y1]) => isCutEdge([x0, -y0], [x1, -y1])
  };
}

/** The cosine of the sharpest turn between two walls that the light shows as one curve: 35 degrees. */
const SMOOTH_TURN_COS = Math.cos((35 * Math.PI) / 180);
/** How many times longer than the next wall a wall is flat up to its end. */
const LONG_WALL_RATIO = 2;

/** The direction and length of a wall on the ground, or null where there is no wall. */
type Wall = [number, number] | null;

/**
 * How far the normal of a wall turns at the end that it shares with another wall, in radians: to
 * the normal that both walls have there. Both walls run in the same direction along the ring.
 */
function getWallTurn(wall: [number, number], other: Wall): number {
  if (!other) {
    return 0;
  }
  const length = Math.hypot(wall[0], wall[1]);
  const otherLength = Math.hypot(other[0], other[1]);
  const dot = wall[0] * other[0] + wall[1] * other[1];
  const cross = wall[0] * other[1] - wall[1] * other[0];
  const isSharp = dot < SMOOTH_TURN_COS * length * otherLength;
  if (isSharp || length >= LONG_WALL_RATIO * otherLength) {
    return 0;
  }
  // To the normal of a much longer wall, or else to the average, where a longer wall counts more.
  return otherLength >= LONG_WALL_RATIO * length
    ? Math.atan2(cross, dot)
    : Math.atan2(cross, length * length + dot);
}

/**
 * How far the normal of the wall from each vertex to the next turns, counterclockwise, at its start
 * and at its end: two angles per vertex, in radians. With them, the light goes smoothly around a
 * rounded corner, as in MapLibre GL JS (`roundedWallNormals`), and a wall that is much longer than
 * the next one keeps one color.
 *
 * `vertexValid` is 0 for a vertex without a wall, such as the last one of a ring. `count` is the
 * number of vertices in use: deck.gl reuses typed arrays, which can hold older values past them.
 */
export function getWallTurns(
  positions: ArrayLike<number>,
  vertexValid: ArrayLike<number>,
  {project, isCut}: WallPlane,
  count = Math.floor(positions.length / 3)
): Float32Array {
  const result = new Float32Array(count * 2);
  const addRing = (places: number[][], start: number) => {
    const walls = places.slice(1).map((place, i): Wall => {
      const previous = places[i];
      const wall: Wall = [place[0] - previous[0], place[1] - previous[1]];
      return (wall[0] === 0 && wall[1] === 0) || isCut?.(previous, place) ? null : wall;
    });
    const last = places[places.length - 1];
    const isClosed = places[0][0] === last[0] && places[0][1] === last[1];
    walls.forEach((wall, i) => {
      if (wall) {
        const before = i > 0 || isClosed ? walls[(i || walls.length) - 1] : null;
        const after = i < walls.length - 1 || isClosed ? walls[(i + 1) % walls.length] : null;
        result[(start + i) * 2] = getWallTurn(wall, before);
        result[(start + i) * 2 + 1] = getWallTurn(wall, after);
      }
    });
  };
  let places: number[][] = [];
  for (let index = 0; index < count; index++) {
    places.push(project(positions, index));
    if (!vertexValid[index]) {
      addRing(places, index + 1 - places.length);
      places = [];
    }
  }
  return result;
}
