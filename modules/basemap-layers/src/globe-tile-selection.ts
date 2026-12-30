// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {getPoleTileIndices, type GlobeTileOptions} from './globe-pole-tiles';
import {MERCATOR_WORLD_SIZE} from './projected-viewport';
import {isTileInBounds, type SourceTileBounds} from './source-tiles';

// On a globe, deck.gl tests a box around some points of a tile against the view. The surface of a large tile goes
// out of this box. So deck.gl can leave out a tile that shows, and all the tiles in it: the view has a hole, or no
// tiles at all. This module tests the surface itself, on a globe with the radius 1 in the axes of the view.

type TileIndex = {x: number; y: number; z: number};
type Point = number[];

/** The area of a tile, in radians. */
type Area = {west: number; south: number; east: number; north: number};

/** The points of the globe on one side of a plane: `dot(axis, point)` is `height` or more. */
type Cap = {axis: Point; height: number};

/** The part of the globe that a view shows: the points in all of the caps, and the corners of its border. */
type VisiblePart = {caps: Cap[]; corners: Point[]};

/** The greatest rounding error of a point on the border of a cap. */
const TOLERANCE = 1e-9;

const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const isInCaps = (point: Point, caps: Cap[]) =>
  caps.every(({axis, height}) => dot(axis, point) >= height - TOLERANCE);

const getPoint = (longitude: number, latitude: number): Point => [
  Math.sin(longitude) * Math.cos(latitude),
  -Math.cos(longitude) * Math.cos(latitude),
  Math.sin(latitude)
];

/** The two points where the borders of two caps meet, if they meet. */
function getMeetingPoints(a: Cap, b: Cap): Point[] {
  const [ax, ay, az] = a.axis;
  const [bx, by, bz] = b.axis;
  const line = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
  const size = dot(line, line);
  const cosine = dot(a.axis, b.axis);
  const shareA = (a.height - b.height * cosine) / size;
  const shareB = (b.height - a.height * cosine) / size;
  const step = Math.sqrt((1 - shareA * a.height - shareB * b.height) / size);
  if (!Number.isFinite(step)) return [];
  return [step, -step].map(value => [
    shareA * ax + shareB * bx + value * line[0],
    shareA * ay + shareB * by + value * line[1],
    shareA * az + shareB * bz + value * line[2]
  ]);
}

function getVisiblePart(viewport: Viewport, camera: Point, radius: number): VisiblePart {
  const cameraDistance = Math.hypot(...camera);
  const caps = [
    // The points before the horizon.
    {axis: camera.map(value => value / cameraDistance), height: 1 / cameraDistance},
    ...Object.values(viewport.getFrustumPlanes()).map(({normal, distance}) => ({
      axis: Array.from(normal, value => -value),
      height: -distance / radius
    }))
    // A plane beside the globe cuts nothing off.
  ].filter(({height}) => height > -1);
  const corners = caps.flatMap((cap, index) => {
    const [x, y, z] = cap.axis;
    return [
      // A border that is a complete circle has no corner. One of its points takes that place.
      getPoint(Math.atan2(x, -y), Math.asin(z) + Math.acos(cap.height)),
      ...caps.slice(0, index).flatMap(other => getMeetingPoints(cap, other))
    ];
  });
  return {caps, corners: corners.filter(point => isInCaps(point, caps))};
}

function getTileArea({x, y, z}: TileIndex): Area {
  const count = 2 ** z;
  const getLongitude = (column: number) => ((2 * column) / count - 1) * Math.PI;
  const getLatitude = (row: number) => Math.atan(Math.sinh((1 - (2 * row) / count) * Math.PI));
  return {west: getLongitude(x), south: getLatitude(y + 1), east: getLongitude(x + 1), north: getLatitude(y)};
}

/** The greatest `dot(vector, point)` of all points of an area. */
function getReach([x, y, z]: Point, {west, south, east, north}: Area): number {
  const turn = Math.atan2(x, -y) - (west + east) / 2;
  const distance = Math.abs(turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI))) - (east - west) / 2;
  const flat = Math.hypot(x, y) * Math.cos(Math.max(0, distance));
  // The best point of the nearest meridian. On the far side of the globe, it is at one of the two edges.
  const latitude = Math.min(Math.max(Math.atan2(z, flat), south), north);
  return Math.max(...[south, latitude, north].map(value => z * Math.sin(value) + flat * Math.cos(value)));
}

/**
 * Whether a view shows a part of an area. The border of this part goes through a corner of the view, a corner of
 * the area or a point where their borders meet. So the test is exact.
 */
function isAreaVisible(area: Area, visiblePart: VisiblePart): boolean {
  const {west, south, east, north} = area;
  const {caps, corners} = visiblePart;
  // Most areas are completely outside of one cap. This test is fast.
  if (caps.some(({axis, height}) => getReach(axis, area) < height)) return false;
  // Two half globes give the area between two meridians. They cannot give the complete world.
  if (east - west > 4) {
    return [{...area, east: 0}, {...area, west: 0}].some(half => isAreaVisible(half, visiblePart));
  }
  const areaCaps: Cap[] = [
    {axis: [Math.cos(west), Math.sin(west), 0], height: 0},
    {axis: [-Math.cos(east), -Math.sin(east), 0], height: 0},
    {axis: [0, 0, 1], height: Math.sin(south)},
    {axis: [0, 0, -1], height: -Math.sin(north)}
  ];
  const areaCorners = [west, east].flatMap(longitude => [getPoint(longitude, south), getPoint(longitude, north)]);
  return (
    corners.some(point => isInCaps(point, areaCaps)) ||
    areaCorners.some(point => isInCaps(point, caps)) ||
    areaCaps.some(areaCap =>
      caps.some(cap =>
        getMeetingPoints(areaCap, cap).some(point => isInCaps(point, areaCaps) && isInCaps(point, caps))
      )
    )
  );
}

/** deck.gl's level for the tiles near the camera, or null if it draws no tiles at the zoom of the view. */
function getTileLevel(viewport: Viewport, options: GlobeTileOptions): number | null {
  const {tileSize = MERCATOR_WORLD_SIZE, zoomOffset = 0, minZoom = 0, maxZoom = Infinity, extent} = options;
  const {zoom} = viewport;
  const level = Math.round(zoom + Math.log2(MERCATOR_WORLD_SIZE / tileSize) + zoomOffset);
  const isOutside =
    zoom < (options.visibleMinZoom ?? -Infinity) ||
    zoom > (options.visibleMaxZoom ?? Infinity) ||
    (minZoom !== 0 && level < minZoom && !extent);
  return isOutside ? null : Math.min(Math.max(level, minZoom), maxZoom);
}

/** The tiles that show between the two edges of the Web Mercator world, and that are not in `selected`. */
function getMissingTileIndices(
  viewport: Viewport,
  selected: readonly TileIndex[],
  level: number,
  minZoom: number,
  bounds: SourceTileBounds[]
): TileIndex[] {
  const radius = Math.hypot(...viewport.projectPosition([0, 0, 0]));
  const camera = viewport.cameraPosition.map(value => value / radius);
  const visiblePart = getVisiblePart(viewport, camera, radius);
  if (!visiblePart.corners.length) return [];

  // A number is exact up to level 26. A globe view has no zoom above 12.
  const getKey = ({x, y, z}: TileIndex) => x + 2 ** z * (y + 2 ** z);
  const selectedKeys = new Set(selected.map(getKey));
  const parentKeys = new Set(
    selected.flatMap(({x, y, z}) =>
      Array.from({length: z}, (_, parent) => getKey({x: x >> (z - parent), y: y >> (z - parent), z: parent}))
    )
  );
  /** Whether the tiles of a level are fine enough for an area. As in deck.gl, a far area has a lower level. */
  const isFineEnough = (z: number, area: Area) => {
    if (z >= level) return true;
    const distance = radius * Math.sqrt(dot(camera, camera) + 1 - 2 * getReach(camera, area));
    return z >= minZoom && z + Math.floor(Math.log2((distance * viewport.scale) / viewport.height)) >= level;
  };
  const result: TileIndex[] = [];
  const visit = (tile: TileIndex): void => {
    const key = getKey(tile);
    if (selectedKeys.has(key) || !bounds.every(area => isTileInBounds(tile, area))) return;
    const {x, y, z} = tile;
    if (!parentKeys.has(key)) {
      const area = getTileArea(tile);
      if (!isAreaVisible(area, visiblePart)) return;
      if (isFineEnough(z, area)) {
        result.push(tile);
        return;
      }
    }
    for (const column of [2 * x, 2 * x + 1]) {
      visit({x: column, y: 2 * y, z: z + 1});
      visit({x: column, y: 2 * y + 1, z: z + 1});
    }
  };
  visit({x: 0, y: 0, z: 0});
  return result;
}

/**
 * The tiles that a globe view shows, but that are not in `selected`, deck.gl's selection for the same options. No
 * tile of the result covers a selected tile, or is in one. The tiles outside of the `extent` or the `tileBounds`
 * are left out, and so are the ones that show only at a pole if the source has a high `minZoom` (see
 * `getPoleTileIndices`). The result is empty if deck.gl selects all tiles that show.
 */
export function getAddedTileIndices(
  viewport: Viewport,
  selected: readonly TileIndex[],
  options: GlobeTileOptions = {},
  tileBounds?: SourceTileBounds | null
): TileIndex[] {
  const level = getTileLevel(viewport, options);
  if (level === null) return [];
  const bounds = [options.extent as SourceTileBounds | null | undefined, tileBounds].filter(value => !!value);
  const missing = getMissingTileIndices(viewport, selected, level, options.minZoom ?? 0, bounds);
  return [...missing, ...getPoleTileIndices(viewport, [...selected, ...missing], options, bounds)];
}
