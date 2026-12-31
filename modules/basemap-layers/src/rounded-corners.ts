// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  getTileUnits,
  isCutEdge,
  LOCAL_TILE_GRID,
  type Point,
  roundRing,
  TILE_SIZE,
  type TileGrid,
  type TileIndex
} from './corner-arcs';
import type {FlatPositionProjector} from './flat-positions';
import {
  addVertices,
  createLngLatConverter,
  createVertexBudget,
  getUndividedRing,
  getWorldRange
} from './projected-tile-data';
import {MERCATOR_WORLD_SIZE, lngLatToMercatorWorld} from './projected-viewport';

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

function getTileGrid({tile, isLngLat, isProjected}: CornerRounding): TileGrid {
  const {min, max} = (isProjected && getWorldRange(tile)) || {min: -Infinity, max: Infinity};
  const toUnits = (value: number) => Math.round(value * TILE_SIZE);
  const worldEdges: [number, number] = [toUnits(min), toUnits(max)];
  if (!isLngLat) {
    return {
      ...LOCAL_TILE_GRID,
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
