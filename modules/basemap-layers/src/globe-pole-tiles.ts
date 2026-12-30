// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {MAX_MERCATOR_LATITUDE, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {isTileInBounds, type SourceTileBounds} from './source-tiles';

// On a globe, the first and the last row of tiles go on from the edge of the Web Mercator world to a pole, as in
// MapLibre GL JS. deck.gl selects a tile by its part in that world only. So a tile beyond a pole, or one
// whose edge is outside the view, would leave a hole in the shape of a wedge.

type TileIndex = {x: number; y: number; z: number};
type Point = number[];

/** The part of the space in which `dot(normal, point)` is not greater than `distance`. */
type HalfSpace = {normal: ArrayLike<number>; distance: number};

/** The options of a tile selection, as those of deck.gl's `getTileIndices`. */
export type PoleTileOptions = {
  tileSize?: number;
  zoomOffset?: number;
  minZoom?: number;
  maxZoom?: number;
  visibleMinZoom?: number | null;
  visibleMaxZoom?: number | null;
  extent?: ArrayLike<number> | null;
};

/** A flat part of the surface between the edge of the world and a pole, on a globe with the radius 1. */
type PoleFace = {points: Point[]; plane: HalfSpace};

const RADIANS = Math.PI / 180;
const POLE_HEIGHT = (90 - MAX_MERCATOR_LATITUDE) * RADIANS;
/** The count of the faces that go around a pole. */
const FACE_COLUMNS = 64;
/** The greatest distance of the faces from the globe, in pixels, up to `MAX_FACE_ROWS`. */
const MAX_FACE_ERROR = 16;
const MAX_FACE_ROWS = 8;
/**
 * How many levels the `minZoom` of a source can be above the level that a view needs at a pole. All tiles of a
 * row meet there, so a view of a pole could ask for thousands of tiles. Such a source draws nothing there.
 */
const MAX_ADDED_LEVELS = 4;
/** The least distance of a point from a plane. Two faces that only have a side in common do not overlap. */
const MIN_DISTANCE = 1e-9;

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The distance between the globe and a face, for a count of rows between the edge of the world and a pole. */
const getFaceError = (rows: number) => 1 - Math.cos(POLE_HEIGHT / rows / 2);

/**
 * The surfaces of the tiles between the edge of the world and a pole, in the axes of a globe view: in each
 * column, a flat face from the edge to the pole, as the image of a tile has, and `rows` smaller faces that
 * follow the globe, as a fill does at the levels up to 9.
 */
function createPoleFaces(pole: 1 | -1, rows: number): PoleFace[] {
  const getPoint = (column: number, height: number, distance = Math.sin(height)): Point => {
    const longitude = ((2 * column) / FACE_COLUMNS - 1) * Math.PI;
    return [distance * Math.sin(longitude), -distance * Math.cos(longitude), pole * Math.cos(height)];
  };
  // The sides of a face touch the circles of latitude from outside, so that the faces cover all of the cap.
  const getCorner = (column: number, height: number) =>
    getPoint(column, height, Math.sin(height) / Math.cos(Math.PI / FACE_COLUMNS));
  // From the edge to the pole: the angles at the center of the globe, from the pole.
  const heights = Array.from({length: rows + 1}, (_, row) => POLE_HEIGHT * (1 - row / rows));
  const ranges = heights.slice(1).map((top, row) => [heights[row], top]);
  if (rows > 1) ranges.push([POLE_HEIGHT, 0]);
  return Array.from({length: FACE_COLUMNS}, (_, column) => column).flatMap(column =>
    ranges.map(([bottom, top]) => ({
      points: [
        getCorner(column, bottom),
        getCorner(column + 1, bottom),
        getCorner(column + 1, top),
        getCorner(column, top)
      ],
      plane: {normal: getPoint(column + 0.5, (bottom + top) / 2), distance: Math.cos((bottom - top) / 2)}
    }))
  );
}

const poleFaces = new Map<number, PoleFace[]>();

/** The parts of flat convex faces that are in all of the half spaces. */
function cutFaces(faces: Point[][], halfSpaces: HalfSpace[]): Point[][] {
  let result = faces;
  for (const {normal, distance} of halfSpaces) {
    result = result.flatMap(face => {
      const depths = face.map(point => distance - dot(normal, point));
      if (depths.every(depth => depth > MIN_DISTANCE)) return [face];
      const part: Point[] = [];
      face.forEach((point, index) => {
        const previous = (index || face.length) - 1;
        const [depth, previousDepth] = [depths[index], depths[previous]];
        if (depth > MIN_DISTANCE !== previousDepth > MIN_DISTANCE) {
          const share = previousDepth / (previousDepth - depth);
          part.push(point.map((value, axis) => face[previous][axis] + share * (value - face[previous][axis])));
        }
        if (depth > MIN_DISTANCE) part.push(point);
      });
      return part.length ? [part] : [];
    });
  }
  return result;
}

/** The longitudes between two meridians that are 180 degrees or less apart. */
function getHalfSpacesOfColumn(x: number, z: number): HalfSpace[] {
  const [west, east] = [x, x + 1].map(column => ((2 * column) / 2 ** z - 1) * Math.PI);
  return [
    {normal: [-Math.cos(west), -Math.sin(west), 0], distance: 0},
    {normal: [Math.cos(east), Math.sin(east), 0], distance: 0}
  ];
}

/** The parts of the surface between the edge of the world and a pole that a globe view shows. */
function getVisibleFaces(viewport: Viewport, pole: 1 | -1, radius: number): Point[][] {
  let rows = 1;
  while (rows < MAX_FACE_ROWS && getFaceError(rows) * radius * viewport.scale > MAX_FACE_ERROR) rows *= 2;
  const faces = poleFaces.get(pole * rows) || createPoleFaces(pole, rows);
  poleFaces.set(pole * rows, faces);
  // The view is larger by the distance of the faces from the globe, so that no visible tile is left out.
  const error = getFaceError(rows);
  const camera = viewport.cameraPosition.map(value => value / radius);
  const planes = Object.values(viewport.getFrustumPlanes()).map(({normal, distance}) => ({
    normal,
    distance: distance / radius + error
  }));
  // The globe with these faces is convex: it hides the ones that do not face the camera.
  const isTowardCamera = ({plane}: PoleFace) => dot(plane.normal, camera) > plane.distance - error;
  return cutFaces(faces.filter(isTowardCamera).map(({points}) => points), planes);
}

/**
 * The tiles of the first and the last row that a globe view shows only between the edge of the Web Mercator
 * world and a pole. `selected` are the tiles that deck.gl selects for the view: no tile of the result covers
 * one of them, or is in one of them. The tiles outside of `extent` or `tileBounds` are left out.
 *
 * A tile gets narrower toward the pole. So its level is the first one at which no visible part of the
 * tile is wider than a tile on a map. As in deck.gl, a part that is far from the camera has a lower level.
 */
export function getPoleTileIndices(
  viewport: Viewport,
  selected: readonly TileIndex[],
  {
    tileSize = MERCATOR_WORLD_SIZE,
    zoomOffset = 0,
    minZoom = 0,
    maxZoom = Infinity,
    visibleMinZoom,
    visibleMaxZoom,
    extent
  }: PoleTileOptions = {},
  tileBounds?: SourceTileBounds | null
): TileIndex[] {
  const {zoom, scale, height, cameraPosition} = viewport;
  /** deck.gl's level for tiles on a map where the world has this width in pixels. */
  const getLevel = (worldWidth: number) => Math.round(Math.log2(worldWidth / tileSize) + zoomOffset);
  if (
    // deck.gl draws no tiles at this zoom.
    (minZoom > 0 && !extent && getLevel(MERCATOR_WORLD_SIZE * 2 ** zoom) < minZoom) ||
    zoom < (visibleMinZoom ?? -Infinity) ||
    zoom > (visibleMaxZoom ?? Infinity)
  ) {
    return [];
  }
  const radius = Math.hypot(...viewport.projectPosition([0, 0, 0]));
  /** The width of the world in pixels at a point: less if the point is more than one view height away. */
  const getWorldWidth = (point: Point) => {
    const distance = Math.hypot(...point.map((value, axis) => value * radius - cameraPosition[axis]));
    const step = Math.max(Math.floor(Math.log2((distance * scale) / height)), 0);
    return (2 * Math.PI * Math.hypot(point[0], point[1]) * radius * scale) / 2 ** step;
  };
  const bounds = [extent as SourceTileBounds | null | undefined, tileBounds].filter(value => !!value);
  const result: TileIndex[] = [];
  const visit = (x: number, z: number, isNorth: boolean, parentFaces: Point[][]): void => {
    const y = isNorth ? 0 : 2 ** z - 1;
    const isSame = (tile: TileIndex) => tile.x === x && tile.y === y && tile.z === z;
    // The tile of level 0 can be in the result for the other pole.
    if ([...selected, ...result].some(isSame) || !bounds.every(area => isTileInBounds({x, y, z}, area))) return;
    const faces = z ? cutFaces(parentFaces, getHalfSpacesOfColumn(x, z)) : parentFaces;
    if (!faces.length) return;
    const level = getLevel(Math.max(...faces.flat().map(getWorldWidth)));
    if (minZoom - level > MAX_ADDED_LEVELS) return;
    const hasSelectedPart = selected.some(
      tile => tile.z > z && tile.x >> (tile.z - z) === x && tile.y >> (tile.z - z) === y
    );
    if (!hasSelectedPart && z >= minZoom && z >= Math.min(level, maxZoom)) {
      result.push({x, y, z});
    } else {
      visit(2 * x, z + 1, isNorth, faces);
      visit(2 * x + 1, z + 1, isNorth, faces);
    }
  };
  visit(0, 0, true, getVisibleFaces(viewport, 1, radius));
  visit(0, 0, false, getVisibleFaces(viewport, -1, radius));
  return result;
}
