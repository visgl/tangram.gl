// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {FilterContext, Viewport} from '@deck.gl/core';
import {isGlobeViewport} from '@tangram.gl/map-utils/viewport';

/** A screen rectangle in pixels, as deck.gl's `cullRect`. */
type CullRect = {x: number; y: number; width: number; height: number};

/**
 * The filter context of a tile sublayer, without the screen rectangle of a pick when the sublayer
 * has `TerrainExtension`.
 *
 * deck.gl picks a pixel with a `cullRect` around it. A tile layer culls a tile whose box at its
 * `zRange` (0 when not set) is outside that rectangle. On a pitched view, a layer on the terrain
 * is not at elevation 0: the pixel shows a tile that the box test drops, and the pick misses.
 * A layer with a `terrainDrawMode` is drawn into the terrain cover, or moved to the height of the
 * surface: it is not culled by the rectangle. Rendering has no `cullRect`, so only picking changes.
 */
export function getTerrainFilterContext<ContextT extends FilterContext>(context: ContextT): ContextT {
  const {layer, cullRect} = context;
  const terrainDrawMode = (layer.state as {terrainDrawMode?: string} | undefined)?.terrainDrawMode;
  return cullRect && terrainDrawMode ? {...context, cullRect: undefined} : context;
}

/**
 * Whether a terrain tile can show in `cullRect`: the rectangle, unprojected at the lowest and the
 * highest elevation of the tile's mesh, overlaps the tile. This is deck.gl's culling of a tile
 * layer with `zRange`, with the elevations of each tile.
 */
export function isTerrainTileInCullRect(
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
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const isBehindCamera = getBehindCameraTest(viewport);
  for (const targetZ of [minZ, maxZ]) {
    for (const corner of corners) {
      const [lng, lat] = viewport.unproject(corner, {targetZ});
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || isBehindCamera(lng, lat, targetZ)) {
        // A pixel above the horizon: its ray meets the elevation behind the camera. The tile is kept.
        return true;
      }
      minLng = Math.min(minLng, lng);
      minLat = Math.min(minLat, lat);
      maxLng = Math.max(maxLng, lng);
      maxLat = Math.max(maxLat, lat);
    }
  }
  return west < maxLng && east > minLng && south < maxLat && north > minLat;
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
  const [centerX, centerY] = viewport.center;
  return (lng, lat, z) => {
    const [x, y] = viewport.projectPosition([lng, lat, z]);
    return (x - cameraX) * (centerX - cameraX) + (y - cameraY) * (centerY - cameraY) < 0;
  };
}
