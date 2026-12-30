// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FilterContext, Viewport} from '@deck.gl/core';
import {isGlobeViewport} from './is-globe-viewport';
import {wrapLongitude} from './projected-tile-selection';

/**
 * A tile whose north or south edge is past this latitude has no neighbor there: the Web Mercator tiles
 * end at 85.05112878°. The next rows of tiles end before it, up to zoom 24.
 */
export const WORLD_EDGE_LATITUDE = 85.051128;

/** How deep the flat faces between the edge of the world and a pole go below the globe, in meters. */
const POLE_FACE_DEPTH = 5941;

/** A screen rectangle in pixels, as deck.gl's `cullRect`. */
type CullRect = {x: number; y: number; width: number; height: number};

/** How the names of deck.gl's passes start that draw the layers into a cover. */
export const COVER_PASS = 'terrain-cover';

/** Whether a pass of deck.gl draws the layers into a cover, the texture of a terrain tile, also for a pick. */
export function isCoverPass(renderPass: string | undefined): boolean {
  return Boolean(renderPass?.startsWith(COVER_PASS));
}

/**
 * The filter context of a tile sublayer, without the screen rectangle of a pick when the sublayer
 * has `TerrainExtension`, and with the view that the covers show.
 *
 * deck.gl picks a pixel with a `cullRect` around it. A tile layer culls a tile whose box at its
 * `zRange` (0 when not set) is outside that rectangle. On a pitched view, a layer on the terrain
 * is not at elevation 0: the pixel shows a tile that the box test drops, and the pick misses.
 * A layer with a `terrainDrawMode` is drawn into the terrain cover, or moved to the height of the
 * surface: it is not culled by the rectangle. Rendering has no `cullRect`, so only picking changes.
 *
 * A tile layer finds the tiles of a view by the `id` of the viewport. A cover keeps the `id` of its
 * first draw. The application can give the view another one.
 */
export function getTerrainFilterContext<ContextT extends FilterContext>(context: ContextT): ContextT {
  const {layer, cullRect, renderPass} = context;
  const terrainDrawMode = (layer.state as {terrainDrawMode?: string} | undefined)?.terrainDrawMode;
  const [view] = isCoverPass(renderPass) ? layer.context.layerManager.getViewports() : [];
  return terrainDrawMode && (cullRect || view)
    ? {...context, cullRect: undefined, viewport: view ?? context.viewport}
    : context;
}

/**
 * The scale of a height at a latitude, relative to that at the center of the view. Web Mercator scales
 * heights with the latitude, as it scales the ground, and so do the GPU and `viewport.project`.
 * `viewport.unproject` takes a `targetZ` at the scale of the view's center.
 */
export function getHeightScale(viewport: Viewport, latitude: number): number {
  if (isGlobeViewport(viewport)) {
    return 1;
  }
  const {latitude: centerLatitude = 0} = viewport as Viewport & {latitude?: number};
  const [center, point] = [centerLatitude, latitude].map(degrees => Math.cos((degrees * Math.PI) / 180));
  return center / point;
}

/**
 * Whether a terrain tile can show in `cullRect`: the rectangle, unprojected at the lowest and the
 * highest elevation of the tile's mesh, overlaps the tile. This is deck.gl's culling of a tile
 * layer with `zRange`, with the elevations of each tile. A repeated map draws the tile in a viewport for
 * each copy of the world.
 */
export function isTerrainTileInCullRect(
  viewport: Viewport,
  cullRect: CullRect,
  boundingBox: [number[], number[]]
): boolean {
  return (viewport.subViewports || [viewport]).some(copy =>
    isTerrainTileInWorldCopy(copy, cullRect, boundingBox)
  );
}

function isTerrainTileInWorldCopy(
  viewport: Viewport,
  cullRect: CullRect,
  [[west, south, minZ], [east, north, maxZ]]: [number[], number[]]
): boolean {
  const x = cullRect.x - viewport.x;
  const y = cullRect.y - viewport.y;
  const corners = [
    [x, y],
    [x + cullRect.width, y],
    [x, y + cullRect.height],
    [x + cullRect.width, y + cullRect.height]
  ];
  const points: number[][] = [];
  const isBehindCamera = getBehindCameraTest(viewport);
  const isGlobe = isGlobeViewport(viewport);
  // The mesh of a tile at the edge of the world goes on to the pole of a globe, at sea level.
  const [isAtSouth, isAtNorth] = [south < -WORLD_EDGE_LATITUDE, north > WORLD_EDGE_LATITUDE];
  const [bottom, top] = [isAtSouth ? -90 : south, isAtNorth ? 90 : north];
  const elevations =
    isGlobe && (isAtSouth || isAtNorth)
      ? [Math.min(minZ, 0) - POLE_FACE_DEPTH, Math.max(maxZ, 0)]
      : [minZ, maxZ];
  const heights = [south, north].flatMap(latitude =>
    elevations.map(elevation => elevation * getHeightScale(viewport, latitude))
  );
  for (const targetZ of [Math.min(...heights), Math.max(...heights)]) {
    for (const corner of corners) {
      const [lng, lat] = viewport.unproject(corner, {targetZ});
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || isBehindCamera(lng, lat, targetZ)) {
        // A pixel above the horizon: its ray meets the elevation behind the camera. The tile is kept.
        return true;
      }
      points.push([lng, lat]);
    }
  }
  // On a globe, the points can be on both sides of longitude 180. They get longitudes near that of the first
  // point, and the tile can be there in the next or the last turn.
  const [firstLng] = points[0];
  const lngs = points.map(([lng]) => (isGlobe ? firstLng + wrapLongitude(lng - firstLng) : lng));
  const lats = points.map(([, lat]) => lat);
  const turns = isGlobe ? [-360, 0, 360] : [0];
  return (
    bottom < Math.max(...lats) &&
    top > Math.min(...lats) &&
    turns.some(turn => west + turn < Math.max(...lngs) && east + turn > Math.min(...lngs))
  );
}

/**
 * A test of whether a point is behind the camera of a Web Mercator viewport. On a globe, it is
 * always false.
 */
function getBehindCameraTest(viewport: Viewport): (lng: number, lat: number, z: number) => boolean {
  if (isGlobeViewport(viewport)) {
    return () => false;
  }
  const [cameraX, cameraY] = viewport.cameraPosition;
  // The axis of the camera that points backward. The `center` of a viewport is not in its copy of the world.
  const [backwardX, backwardY] = viewport.viewMatrixInverse.slice(8);
  return (lng, lat, z) => {
    const [x, y] = viewport.projectPosition([lng, lat, z]);
    return (x - cameraX) * backwardX + (y - cameraY) * backwardY > 0;
  };
}
