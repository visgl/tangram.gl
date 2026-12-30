// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getFillRings} from './fill-rings';
import type {GlobeTile} from './globe-tile-clip-extension';
import {cutPolygonAtEdge, swapAxes} from './projected-tile-data';
import {MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from './projected-viewport';

// Web Mercator tiles end at latitude 85.05. MapLibre GL JS stretches the first and the last row of tiles to
// the poles of a globe: each fill that has a side on that edge goes on to the pole, along the meridians.

/** The latitudes of the edges of the world, equal to those of the converted features of a tile. */
const [SOUTH_EDGE, NORTH_EDGE] = [0, MERCATOR_WORLD_SIZE].map(y => mercatorWorldToLngLat([0, y])[1]);

/** A row of a `GeoJsonLayer` sublayer that draws one polygon. */
type PolygonRow = {geometry: {coordinates: number[][][]}};

/** The poles that a row of tiles reaches: both in the tile of level 0. */
function getPolesOfTile([, y, z]: GlobeTile): {edge: number; pole: number}[] {
  return [
    ...(y <= 0 ? [{edge: NORTH_EDGE, pole: 90}] : []),
    ...(y >= 2 ** z - 1 ? [{edge: SOUTH_EDGE, pole: -90}] : [])
  ];
}

/**
 * The part of a polygon in the world, and one part between the edge and the pole for each of its sides
 * on the edge. The parts do not overlap, so a translucent fill has one color. Returns null if the polygon
 * has no part past the edge, and no side on it.
 */
function getPolygonsToPole(rings: number[][][], edge: number, pole: number): number[][][][] | null {
  const isInside = (latitude: number) => (pole > 0 ? latitude < edge : latitude > edge);
  const isOnEdge = (position?: number[]) => position?.[1] === edge;
  const isStretched = rings[0]?.some(
    (position, index, ring) =>
      !isInside(position[1]) && (!isOnEdge(position) || isOnEdge(ring[index - 1]))
  );
  if (!isStretched) {
    return null;
  }
  // The ring starts where it did: far from the edge, deck.gl then divides it into the same triangles.
  const first = rings[0].find(([, latitude]) => isInside(latitude));
  const isFirst = ([x, y]: number[]) => x === first?.[0] && y === first[1];
  const inside: number[][][][] = cutPolygonAtEdge(swapAxes(rings), edge, isInside).map(polygon => {
    const [ring, ...holes]: number[][][] = swapAxes(polygon);
    const start = ring.findIndex(isFirst);
    return [start > 0 ? [...ring.slice(start), ...ring.slice(1, start + 1)] : ring, ...holes];
  });
  const toPole = ([longitude, , ...rest]: number[]) => [longitude, pole, ...rest];
  const parts: number[][][][] = [];
  for (const [ring] of inside) {
    ring.forEach((position, index) => {
      if (isOnEdge(position) && isOnEdge(ring[index - 1])) {
        const [west, east] = [ring[index - 1], position].sort(([a], [b]) => a - b);
        parts.push([[west, east, toPole(east), toPole(west), west]]);
      }
    });
  }
  return [...inside, ...parts];
}

/**
 * The rows of a flat fill of a tile on a globe, whose polygons go on to the pole where they reach the edge
 * of the first or the last row of tiles. Each part has a row of its own, with the other properties of the
 * row of its polygon. Returns `rows` itself if no polygon goes to such an edge.
 */
export function getFillRowsToPoles<T extends PolygonRow>(rows: T[], tile: GlobeTile): T[] {
  let result = rows;
  for (const {edge, pole} of getPolesOfTile(tile)) {
    let isStretched = false;
    const stretched = result.flatMap(row => {
      const polygons = getPolygonsToPole(getFillRings(row.geometry.coordinates), edge, pole);
      if (!polygons) return row;
      isStretched = true;
      return polygons.map(coordinates => ({...row, geometry: {...row.geometry, coordinates}}));
    });
    if (isStretched) result = stretched;
  }
  return result;
}
