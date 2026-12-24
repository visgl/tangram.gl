// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from './projected-viewport';

type TileIndex = {x: number; y: number; z: number};

/**
 * The longest step between two vertices of a line or ring, as a share of the tile's side. A
 * straight edge in a tile is straight in Web Mercator space and curved in another projection:
 * longer steps, such as the edges of a polygon cut at the tile's sides, get more vertices, so
 * that the view projects the curve and not its chord.
 */
const MAX_STEP = 1 / 16;
/**
 * The range of tile-local coordinates that a step is measured in: the tile and a buffer of its
 * own size on each side. Tiles come from servers the application does not control, and a corrupt
 * coordinate far outside the tile must not ask for millions of vertices.
 */
const MIN_COORDINATE = -1;
const MAX_COORDINATE = 2;
/** The most parts one step is divided into, whatever its length. */
const MAX_STEP_PARTS = 64;
/** The most vertices added to the features of one tile. Past it, steps are left whole. */
export const MAX_ADDED_VERTICES = 65536;

/** The count of vertices that the features of one tile can still get. */
type VertexBudget = {remaining: number};

const clampCoordinate = (value: number) =>
  Math.max(MIN_COORDINATE, Math.min(MAX_COORDINATE, value));

/** The count of parts a step between two tile-local positions is divided into: 1 or more. */
function getStepParts(from: number[], to: number[]): number {
  const length = Math.max(
    Math.abs(clampCoordinate(to[0]) - clampCoordinate(from[0])),
    Math.abs(clampCoordinate(to[1]) - clampCoordinate(from[1]))
  );
  const parts = Math.min(MAX_STEP_PARTS, Math.ceil(length / MAX_STEP));
  // A coordinate that is not a number has no length.
  return parts >= 1 ? parts : 1;
}

/** A line or ring of tile-local positions, with vertices added along its long steps. */
function addVertices(line: number[][], budget: VertexBudget): number[][] {
  const result: number[][] = [];
  line.forEach((position, index) => {
    const previous = line[index - 1];
    if (previous) {
      const parts = getStepParts(previous, position);
      // A step that the budget does not cover is left whole.
      if (parts - 1 <= budget.remaining) {
        budget.remaining -= parts - 1;
        for (let part = 1; part < parts; part++) {
          const t = part / parts;
          result[result.length] = previous.map(
            (value, axis) => value + (position[axis] - value) * t
          );
        }
      }
    }
    result[result.length] = position;
  });
  return result;
}

/** The coordinates of a geometry, with vertices added along the long steps of lines and rings. */
function addGeometryVertices(type: string, coordinates: any, budget: VertexBudget): any {
  switch (type) {
    case 'LineString':
      return addVertices(coordinates, budget);
    case 'MultiLineString':
    case 'Polygon':
      return coordinates.map((line: number[][]) => addVertices(line, budget));
    case 'MultiPolygon':
      return coordinates.map((polygon: number[][][]) =>
        polygon.map(ring => addVertices(ring, budget))
      );
    default:
      return coordinates;
  }
}

/** The range of tile-local x that is inside the world. Positions within `tolerance` are on its edge. */
type WorldRange = {min: number; max: number; tolerance: number};

/**
 * How far inside the antimeridian features end, as a share of the width of the world: 4 mm. A
 * projection moves a longitude past 180 degrees to the other side of the world, and one of
 * exactly 180 degrees can come back as -180.
 */
const ANTIMERIDIAN_INSET = 1e-10;

/** The x range of the world in a tile, or `null` if the tile is not at the antimeridian. */
function getWorldRange({x, z}: TileIndex): WorldRange | null {
  const scale = 2 ** z;
  const inset = ANTIMERIDIAN_INSET * scale;
  const min = x === 0 ? inset : -Infinity;
  const max = x === scale - 1 ? 1 - inset : Infinity;
  return min === -Infinity && max === Infinity ? null : {min, max, tolerance: 2 * inset};
}

/** A line with its positions at the antimeridian moved onto the edge, such as the 180 degree meridian. */
function snapToEdge(line: number[][], {min, max, tolerance}: WorldRange): number[][] {
  return line.map(position => {
    const [x, ...rest] = position;
    if (Math.abs(x - min) <= tolerance) return [min, ...rest];
    return Math.abs(x - max) <= tolerance ? [max, ...rest] : position;
  });
}

/**
 * The parts of a line on one side of `edge`. Each cut is calculated from the position inside, so
 * that two features that share a step get the same position there.
 */
function cutLineAtEdge(line: number[][], edge: number, isInside: (x: number) => boolean): number[][][] {
  const parts: number[][][] = [];
  let part: number[][] | null = null;
  line.forEach((position, index) => {
    const previous = line[index - 1];
    const inside = isInside(position[0]);
    if (previous && inside !== isInside(previous[0])) {
      const [from, to] = inside ? [position, previous] : [previous, position];
      const t = (edge - from[0]) / (to[0] - from[0]);
      const cut = from.map((value, axis) => (axis === 0 ? edge : value + (to[axis] - value) * t));
      if (inside) {
        part = [cut];
        parts.push(part);
      } else {
        part!.push(cut);
        part = null;
      }
    }
    if (inside) {
      if (!part) {
        part = [];
        parts.push(part);
      }
      part.push(position);
    }
  });
  return parts;
}

/** The parts of a line inside the world. */
function cutLine(source: number[][], range: WorldRange): number[][][] {
  const {min, max} = range;
  const line = snapToEdge(source, range);
  if (line.every(([x]) => x >= min && x <= max)) return [line];
  return cutLineAtEdge(line, min, x => x >= min)
    .flatMap(part => cutLineAtEdge(part, max, x => x <= max))
    .filter(part => part.length > 1);
}

/** The x positions where a closed ring crosses a horizontal line, in ascending order. */
function getCrossings(ring: number[][], y: number): number[] {
  const crossings: number[] = [];
  for (let i = 1; i < ring.length; i++) {
    const [x0, y0] = ring[i - 1];
    const [x1, y1] = ring[i];
    if (y0 > y !== y1 > y) crossings.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
  }
  return crossings.sort((a, b) => a - b);
}

/** A position inside a closed ring. A vertex of a hole can be on the side of its outer ring. */
function getPositionInRing(ring: number[][]): number[] {
  const [y0, y1] = [...new Set(ring.map(position => position[1]))].sort((a, b) => a - b);
  const y = (y0 + y1) / 2;
  const [x0, x1] = getCrossings(ring, y);
  return [(x0 + x1) / 2, y];
}

/** Whether a position is in a closed ring. */
function isInRing([x, y]: number[], ring: number[][]): boolean {
  return getCrossings(ring, y).filter(crossing => crossing > x).length % 2 === 1;
}

/**
 * The polygons that are left of a polygon on one side of `edge`: the side where `isInside` is
 * true, which does not include the edge. The polygon covers the edge between its first and second
 * crossing, its third and fourth, and so on: the parts of the rings are joined there. A hole that
 * goes past the edge, or has a side on it, is then a part of the outer ring. As a ring of its own
 * it would have a side in common with the outer ring, and the two sides differ in a projection
 * that curves the edge.
 */
function cutPolygonAtEdge(
  rings: number[][][],
  edge: number,
  isInside: (x: number) => boolean
): number[][][][] {
  // A ring that only touches the edge at a point stays as it is.
  const isCut = (ring: number[][]) =>
    ring.some(([x], i) => !isInside(x) && (x !== edge || (i > 0 && ring[i - 1][0] === edge)));
  const outerRings: number[][][] = [];
  const holes: number[][][] = [];
  const parts: number[][][] = [];
  rings.forEach((ring, index) => {
    if (!isCut(ring)) {
      (index === 0 ? outerRings : holes).push(ring);
    } else {
      const start = ring.findIndex(([x]) => !isInside(x));
      // Start outside, so that no part goes on past the end of the ring.
      const closed = [...ring.slice(start, -1), ...ring.slice(0, start + 1)];
      parts.push(...cutLineAtEdge(closed, edge, isInside));
    }
  });
  if (!parts.length) return outerRings.length ? [[...outerRings, ...holes]] : [];

  // Part `i` starts at end `2 * i` and stops at end `2 * i + 1`.
  const getY = (end: number) => {
    const part = parts[end >> 1];
    return part[end & 1 ? part.length - 1 : 0][1];
  };
  const ends = Array.from({length: parts.length * 2}, (_, end) => end).sort((a, b) => getY(a) - getY(b));
  const joined: number[] = [];
  for (let i = 0; i < ends.length; i += 2) {
    joined[ends[i]] = ends[i + 1];
    joined[ends[i + 1]] = ends[i];
  }
  const used = new Set<number>();
  for (let first = 0; first < parts.length; first++) {
    if (used.has(first)) continue;
    const ring: number[][] = [];
    for (let end = 2 * first; !used.has(end >> 1); end = joined[end ^ 1]) {
      const part = parts[end >> 1];
      for (const position of end & 1 ? [...part].reverse() : part) ring.push(position);
      used.add(end >> 1);
    }
    ring.push(ring[0]);
    outerRings.push(ring);
  }
  if (outerRings.length === 1) return [[...outerRings, ...holes]];
  const positions = holes.map(getPositionInRing);
  return outerRings.map(outer => [outer, ...holes.filter((_, i) => isInRing(positions[i], outer))]);
}

/** The polygons that are left of a polygon inside the world. */
function cutPolygon(source: number[][][], range: WorldRange): number[][][][] {
  const {min, max} = range;
  const rings = source.map(ring => snapToEdge(ring, range));
  return cutPolygonAtEdge(rings, min, x => x > min).flatMap(polygon =>
    cutPolygonAtEdge(polygon, max, x => x < max)
  );
}

/**
 * The part of a line or polygon inside the world, or `null` if none is left. Points keep their
 * position. The buffer of a tile at the antimeridian goes past it: there, a projection puts the
 * vertices on the other side of the world, a line crosses the whole view, and a ring crosses
 * itself, so that its fill covers its holes.
 */
function cutGeometry(geometry: any, range: WorldRange): any {
  const {type, coordinates} = geometry;
  const isMulti = type.startsWith('Multi');
  const cut = type.endsWith('LineString') ? cutLine : type.endsWith('Polygon') ? cutPolygon : null;
  if (!cut) return geometry;
  const parts = (isMulti ? coordinates : [coordinates]).flatMap((part: any) => cut(part, range));
  if (!parts.length) return null;
  return parts.length === 1 && !isMulti
    ? {...geometry, coordinates: parts[0]}
    : {...geometry, type: isMulti ? type : `Multi${type}`, coordinates: parts};
}

const geographicTiles = new WeakMap<object, Map<string, any[]>>();

/**
 * Convert local features to longitude and latitude. Only projected views need extra
 * vertices on long edges, and lines and polygons that end at the antimeridian. Keep the two
 * results separate for each tile.
 */
export function getTileFeaturesInLngLat(features: any[], index: TileIndex, densify = true): any[] {
  const key = `${densify}/${index.x}/${index.y}/${index.z}`;
  let cache = geographicTiles.get(features);
  if (!cache) {
    cache = new Map();
    geographicTiles.set(features, cache);
  }
  let converted = cache.get(key);
  if (!converted) {
    const scale = 2 ** index.z;
    const budget: VertexBudget = {remaining: MAX_ADDED_VERTICES};
    const convertCoordinates = (coordinates: any): any => {
      if (typeof coordinates[0] === 'number') {
        const [x, y, ...rest] = coordinates;
        return [
          ...mercatorWorldToLngLat([
            (MERCATOR_WORLD_SIZE * (index.x + x)) / scale,
            MERCATOR_WORLD_SIZE * (1 - (index.y + y) / scale)
          ]),
          ...rest
        ];
      }
      return coordinates.map(convertCoordinates);
    };
    const worldRange = densify ? getWorldRange(index) : null;
    const convertGeometry = (source: any): any => {
      if (source?.type === 'GeometryCollection') {
        const geometries = source.geometries.map(convertGeometry);
        return {...source, geometries: geometries.filter((geometry: any) => geometry !== null)};
      }
      const geometry = source && worldRange ? cutGeometry(source, worldRange) : source;
      return (
        geometry && {
          ...geometry,
          coordinates: convertCoordinates(
            densify
              ? addGeometryVertices(geometry.type, geometry.coordinates, budget)
              : geometry.coordinates
          )
        }
      );
    };
    converted = features.map(feature => ({...feature, geometry: convertGeometry(feature.geometry)}));
    cache.set(key, converted);
  }
  return converted;
}
