// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {isGlobeViewport} from './is-globe-viewport';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {isProjectedViewport} from './projected-viewport';

/** The index of a Web Mercator tile. */
export type TileIndex = {x: number; y: number; z: number};

/**
 * The center of a view: a point in Web Mercator world units (0 to 1) for a map view, or a unit
 * vector for a globe view.
 */
type ViewCenter =
  | {kind: 'map'; x: number; y: number}
  | {kind: 'globe'; x: number; y: number; z: number};

const MAX_MERCATOR_LATITUDE = 85.0511287798066;

/** The Web Mercator world units (0 to 1, y down) of a longitude and latitude, in degrees. */
function getMercatorPoint(longitude: number, latitude: number): [number, number] {
  const clamped = Math.max(-MAX_MERCATOR_LATITUDE, Math.min(MAX_MERCATOR_LATITUDE, latitude));
  const y = Math.asinh(Math.tan((clamped * Math.PI) / 180));
  return [(((longitude + 180) / 360) % 1 + 1) % 1, (1 - y / Math.PI) / 2];
}

/** The unit vector of a longitude and latitude, in radians. */
function getUnitVector(longitude: number, latitude: number): [number, number, number] {
  const cosLatitude = Math.cos(latitude);
  return [cosLatitude * Math.cos(longitude), cosLatitude * Math.sin(longitude), Math.sin(latitude)];
}

/**
 * The center of a viewport, or null where the order of tile loads stays as the traversal gives
 * it: in a projected view and in a first-person view, the distance from the view center is not
 * the Web Mercator or the spherical distance.
 */
function getViewCenter(viewport: Viewport): ViewCenter | null {
  const {longitude, latitude} = viewport as Viewport & {longitude?: number; latitude?: number};
  if (
    !viewport.isGeospatial ||
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    isProjectedViewport(viewport) ||
    isGeographicFirstPersonViewport(viewport)
  ) {
    return null;
  }
  const lng = longitude as number;
  const lat = latitude as number;
  if (isGlobeViewport(viewport)) {
    const [x, y, z] = getUnitVector((lng * Math.PI) / 180, (lat * Math.PI) / 180);
    return {kind: 'globe', x, y, z};
  }
  const [x, y] = getMercatorPoint(lng, lat);
  return {kind: 'map', x, y};
}

/**
 * The squared distance of the center of a tile from a view center: in Web Mercator world units
 * for a map view, across the edge of the world where that is shorter, and the squared chord on
 * the unit sphere for a globe view.
 */
function getSquaredDistance(center: ViewCenter, index: TileIndex): number {
  const scale = 2 ** index.z;
  const tileX = ((((index.x + 0.5) / scale) % 1) + 1) % 1;
  const tileY = (index.y + 0.5) / scale;
  if (center.kind === 'map') {
    const dx = Math.abs(tileX - center.x);
    const dy = tileY - center.y;
    return Math.min(dx, 1 - dx) ** 2 + dy ** 2;
  }
  const latitude = Math.atan(Math.sinh(Math.PI * (1 - 2 * tileY)));
  const [x, y, z] = getUnitVector(tileX * 2 * Math.PI - Math.PI, latitude);
  return (x - center.x) ** 2 + (y - center.y) ** 2 + (z - center.z) ** 2;
}

/**
 * Orders the vector tile loads of a `BasemapLayer` from the view center outward, as MapLibre GL
 * JS orders the tiles that cover its view. Each tile selection records the center of its view.
 * The priority of a tile is its squared distance from the nearest view center: the request
 * scheduler and the fill workers start the lowest first. Tiles of a view that has no center
 * (see `getViewCenter`) all have the priority 0, and keep the order in which they were queued.
 */
export class TileCenterPriority {
  private readonly centers = new Map<string, ViewCenter>();

  /** Records the center of a view at a tile selection. */
  noteViewport(viewport: Viewport): void {
    const center = getViewCenter(viewport);
    if (center) {
      this.centers.set(viewport.id, center);
    } else {
      this.centers.delete(viewport.id);
    }
  }

  /** The priority of a tile: lower values load first, and 0 where no view has a center. */
  getPriority(index: TileIndex | null | undefined): number {
    if (!index || this.centers.size === 0) {
      return 0;
    }
    let priority = Infinity;
    for (const center of this.centers.values()) {
      priority = Math.min(priority, getSquaredDistance(center, index));
    }
    return priority;
  }
}
