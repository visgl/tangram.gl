// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MERCATOR_WORLD_SIZE, mercatorWorldToLngLat} from './projected-viewport';
import {getLastVertex, setLastVertex} from './ring-vertices';
import {setLocalTileFeatures} from './tile-geometry';

type TileIndex = {x: number; y: number; z: number};

/**
 * The view that draws the lines and rings of a tile in longitude and latitude. A straight edge in a
 * tile is straight in Web Mercator space and curved in another projection: long steps, such as the
 * edges of a polygon cut at the tile's sides, get more vertices, so that the view draws the curve and
 * not its chord. In a `'projected'` view, lines and polygons also end at the antimeridian. `null`
 * keeps the positions as they are.
 */
export type GeographicTileView = 'projected' | 'globe' | null;

/** The longest step between two vertices in a projected view, as a share of the tile's side. */
const MAX_PROJECTED_STEP = 1 / 16;

/**
 * The longest step between two vertices on a globe, as a share of the tile's side. The distance from
 * the curve to its chord grows with the square of the step: with this step, it is a tenth of a pixel
 * at the tile's own zoom level, or less. That is 1/16 of a tile of level 4, and a whole one of level 12,
 * past which a `GlobeView` draws a Web Mercator map.
 */
function getMaxGlobeStep(z: number): number {
  return 2 ** (z / 2 - 6);
}

/**
 * On a globe, the polygons of a tile are cut into cells: the triangles of a polygon are flat, and lie
 * below the sphere. With cells of two steps, that is 0.4 pixels at the tile's own zoom level, or less.
 * Near the limb of the globe, deeper triangles would overlap on the screen.
 */
const STEPS_PER_CELL = 2;
/** The step is half a tile at this level: its polygons, and those of the next levels, need no cells. */
const MIN_LEVEL_WITHOUT_CELLS = 10;

/**
 * The range of tile-local coordinates that a step is measured in, and that the lines and polygons of a
 * tile are drawn in on a globe: the tile and a buffer of its own size on each side. Tiles come from
 * servers the application does not control, and a corrupt coordinate far outside the tile must not ask
 * for millions of vertices or cells.
 */
const MIN_COORDINATE = -1;
const MAX_COORDINATE = 2;
/** The most parts one step is divided into, whatever its length. */
const MAX_STEP_PARTS = 64;
/** The most vertices added to the features of one tile. Past it, steps are left whole. */
export const MAX_ADDED_VERTICES = 65536;
/** The most cells added to the polygons of one tile, past the first one of each polygon. */
const MAX_ADDED_CELLS = 65536;

/** The vertices and cells that the features of one tile can still get, and the size of its steps. */
type TileBudget = {
  vertices: number;
  cells: number;
  /** The longest step, as a share of the tile's side. */
  maxStep: number;
  /** The size of the cells of polygons, in degrees, or 0 for none. */
  cellSize: number;
  /** Whether a step was left whole for lack of vertices, or the polygons have too many cells. */
  isExceeded?: boolean;
};

/** The vertices that lines and rings can still get. */
export type VertexBudget = Pick<TileBudget, 'vertices' | 'isExceeded'>;

/** The budget of lines and rings that have no added vertices yet. */
export const createVertexBudget = (): VertexBudget => ({vertices: MAX_ADDED_VERTICES});

const clampCoordinate = (value: number) =>
  Math.max(MIN_COORDINATE, Math.min(MAX_COORDINATE, value));

/** The count of parts a step between two tile-local positions is divided into: 1 or more. */
function getStepParts(from: number[], to: number[], maxStep: number): number {
  const length = Math.max(
    Math.abs(clampCoordinate(to[0]) - clampCoordinate(from[0])),
    Math.abs(clampCoordinate(to[1]) - clampCoordinate(from[1]))
  );
  const parts = Math.min(MAX_STEP_PARTS, Math.ceil(length / maxStep));
  // A coordinate that is not a number has no length.
  return parts >= 1 ? parts : 1;
}

/**
 * A line or ring of tile-local positions, with vertices added along its steps that are longer than
 * `maxStep`, a share of the tile's side.
 */
export function addVertices(line: number[][], maxStep: number, budget: VertexBudget): number[][] {
  const result: number[][] = [];
  line.forEach((position, index) => {
    const previous = line[index - 1];
    if (previous) {
      const parts = getStepParts(previous, position, maxStep);
      // A step that the budget does not cover is left whole.
      if (parts - 1 <= budget.vertices) {
        budget.vertices -= parts - 1;
        for (let part = 1; part < parts; part++) {
          const t = part / parts;
          result[result.length] = previous.map(
            (value, axis) => value + (position[axis] - value) * t
          );
        }
      } else {
        budget.isExceeded = true;
      }
    }
    result[result.length] = position;
  });
  return result;
}

/**
 * Takes the cells of a polygon, past the first one, from the budget of its tile. deck.gl cuts a polygon
 * along the lines of a grid that starts at longitude and latitude 0 (see `DrapedPolygonLayer`). The ring
 * is in degrees.
 */
function countCells(outerRing: number[][] | undefined, budget: TileBudget): void {
  let count = 1;
  for (const axis of [0, 1]) {
    let min = Infinity;
    let max = -Infinity;
    for (const position of outerRing ?? []) {
      if (position[axis] < min) min = position[axis];
      if (position[axis] > max) max = position[axis];
    }
    count *= Math.max(1, Math.ceil(max / budget.cellSize) - Math.floor(min / budget.cellSize));
  }
  budget.cells -= count - 1;
  budget.isExceeded ||= budget.cells < 0;
}

/** The coordinates of a geometry, with each line, ring and list of points converted. */
function convertLines(
  type: string,
  coordinates: any,
  convert: (line: number[][], type: string) => number[][]
): any {
  switch (type) {
    case 'Point':
      return coordinates.length ? convert([coordinates], type)[0] : coordinates;
    case 'MultiPoint':
    case 'LineString':
      return convert(coordinates, type);
    case 'MultiPolygon':
      return coordinates.map((polygon: number[][][]) => polygon.map(ring => convert(ring, type)));
    default:
      return coordinates.map((line: number[][]) => convert(line, type));
  }
}

/** Returns a function that converts tile-local positions to longitudes and latitudes. */
export function createLngLatConverter(tile: TileIndex): (position: number[]) => number[] {
  const scale = 2 ** tile.z;
  return ([x, y, ...rest]) => [
    ...mercatorWorldToLngLat([
      (MERCATOR_WORLD_SIZE * (tile.x + x)) / scale,
      MERCATOR_WORLD_SIZE * (1 - (tile.y + y) / scale)
    ]),
    ...rest
  ];
}

/** A tile-local ring before `addVertices`, and the longest step that it was divided with. */
export type UndividedRing = {ring: number[][]; maxStep: number};

const undividedRings = new WeakMap<number[][], UndividedRing>();

/**
 * What a ring of a result of `getTileFeaturesInLngLat` was before it got more vertices. Undefined for a
 * ring without added vertices.
 */
export function getUndividedRing(ring: number[][]): UndividedRing | undefined {
  return undividedRings.get(ring);
}

/** Records what `getUndividedRing` returns for a copy of a ring, such as a raised one. */
export function setUndividedRing(ring: number[][], undivided: UndividedRing): void {
  undividedRings.set(ring, undivided);
}

/** A range of tile-local x, such as the part inside the world. Positions within `tolerance` are on its edge. */
type CutRange = {min: number; max: number; tolerance: number};

/**
 * How far inside the antimeridian features end, as a share of the width of the world: 4 mm. A
 * projection moves a longitude past 180 degrees to the other side of the world, and one of
 * exactly 180 degrees can come back as -180.
 */
const ANTIMERIDIAN_INSET = 1e-10;

/** The x range of the world in a tile, or `null` if the tile is not at the antimeridian. */
export function getWorldRange({x, z}: TileIndex): CutRange | null {
  const scale = 2 ** z;
  const inset = ANTIMERIDIAN_INSET * scale;
  const min = x === 0 ? inset : -Infinity;
  const max = x === scale - 1 ? 1 - inset : Infinity;
  return min === -Infinity && max === Infinity ? null : {min, max, tolerance: 2 * inset};
}

/** A line with its positions at the antimeridian moved onto the edge, such as the 180 degree meridian. */
function snapToEdge(line: number[][], {min, max, tolerance}: CutRange): number[][] {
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

/** The parts of a line inside a range. */
function cutLine(source: number[][], range: CutRange): number[][][] {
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
export function cutPolygonAtEdge(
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

/** The polygons that are left of a polygon inside a range. */
function cutPolygon(source: number[][][], range: CutRange): number[][][][] {
  const {min, max} = range;
  const rings = source.map(ring => snapToEdge(ring, range));
  return cutPolygonAtEdge(rings, min, x => x > min).flatMap(polygon =>
    cutPolygonAtEdge(polygon, max, x => x < max)
  );
}

/**
 * The part of a line or polygon inside a range, or `null` if none is left. Points keep their
 * position. For a projected view, that is the range inside the world. The buffer of a tile at the
 * antimeridian goes past it: there, a projection puts the vertices on the other side of the world, a
 * line crosses the whole view, and a ring crosses itself, so that its fill covers its holes.
 */
function cutGeometry(geometry: any, range: CutRange): any {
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

/** What the layers of a tile need to know, for its features converted for a view. */
type TileContent = {
  /** The size of the cells of its polygons, in degrees, or 0 for none. */
  cellSize: number;
  /** The source layers whose lines and polygons end at the edges of the tile. */
  unbufferedSourceLayers: Set<unknown>;
};

const tileContents = new WeakMap<object, TileContent>();

/** The features of a tile that were converted to longitude and latitude. */
type ConvertedTile = {
  features: any[];
  index: TileIndex;
  /** The feature of the tile that each converted feature was made from, made when first read. */
  sources?: Map<any, any>;
};

/** What the results of `getTileFeaturesInLngLat` were made from, by result. */
const convertedTiles = new WeakMap<object, ConvertedTile>();

/**
 * The greatest distance of nested tile-local coordinates from the center of the tile, along x or y, as
 * a share of half the tile's side: 1 at an edge of the tile, and more in its buffer.
 */
function getTileReach(coordinates: any[]): number {
  return typeof coordinates[0] === 'number'
    ? Math.max(Math.abs(2 * coordinates[0] - 1), Math.abs(2 * coordinates[1] - 1))
    : coordinates.reduce((reach, child) => Math.max(reach, getTileReach(child)), 0);
}

/** The reach of the range of coordinates that a tile is drawn in on a globe. */
const MAX_TILE_REACH = 2 * MAX_COORDINATE - 1;

/** Nested coordinates with x and y in the place of each other. */
export function swapAxes(coordinates: any): any {
  if (typeof coordinates[0] === 'number') {
    const [x, y, ...rest] = coordinates;
    return [y, x, ...rest];
  }
  return coordinates.map(swapAxes);
}

/**
 * The part of a line or polygon in the tile and the buffer around it, or `null` if none is left. Points
 * keep their position. Few tiles have coordinates past the buffer: a server that does not cut its
 * features, or a corrupt tile.
 */
function cutAtTileRange(geometry: any): any {
  if (geometry.type.endsWith('Point')) return geometry;
  const reach = getTileReach(geometry.coordinates);
  if (reach <= MAX_TILE_REACH) return geometry;
  // There would be no end to the cells of a polygon that has none.
  if (!Number.isFinite(reach)) return null;
  const range: CutRange = {min: MIN_COORDINATE, max: MAX_COORDINATE, tolerance: 0};
  // Along x, and then along y in the place of x.
  let result = geometry;
  for (let axis = 0; axis < 2 && result; axis++) {
    const cut = cutGeometry(result, range);
    result = cut && {...cut, coordinates: swapAxes(cut.coordinates)};
  }
  return result;
}

/**
 * Whether an edge of the tile cuts a line or a ring: the line ends there, or the ring has a side there. A
 * road along an edge, or a building that touches it, is complete.
 */
function isCutAtTileEdge(positions: number[][], isRing: boolean): boolean {
  /** Whether both positions of a step are on one edge, or only the first one is. */
  const isOnEdge = (from: number[], to: number[], isAlong: boolean) =>
    [0, 1].some(
      axis =>
        (from[axis] === 0 || from[axis] === 1) &&
        (from[axis] === to[axis]) === isAlong &&
        (!isAlong || from[1 - axis] !== to[1 - axis])
    );
  const last = positions.length - 1;
  if (last < 1) return false;
  return isRing
    ? positions.some((position, index) => index > 0 && isOnEdge(positions[index - 1], position, true))
    : isOnEdge(positions[0], positions[1], false) || isOnEdge(positions[last], positions[last - 1], false);
}

/** Whether an edge of the tile cuts one of the lines or rings of a geometry. */
function hasCutAtTileEdge({type, coordinates}: any): boolean {
  if (type.startsWith('Multi')) {
    return coordinates.some((part: any) => hasCutAtTileEdge({type: type.slice(5), coordinates: part}));
  }
  return type === 'Polygon'
    ? coordinates.some((ring: number[][]) => isCutAtTileEdge(ring, true))
    : isCutAtTileEdge(coordinates, false);
}

/**
 * The source layers whose lines and polygons end at the edges of the tile: none goes on past an edge,
 * and an edge cuts at least one. Most tiles have a buffer: the first feature past an edge shows it.
 */
function getUnbufferedSourceLayers(features: any[]): Set<unknown> {
  const buffered = new Set<unknown>();
  const unbuffered = new Set<unknown>();
  for (const {geometry, properties} of features) {
    const sourceLayer = properties?.layerName;
    if (!geometry?.coordinates || geometry.type.endsWith('Point') || buffered.has(sourceLayer)) continue;
    const reach = getTileReach(geometry.coordinates);
    if (reach > 1) {
      buffered.add(sourceLayer);
      unbuffered.delete(sourceLayer);
    } else if (reach === 1 && !unbuffered.has(sourceLayer) && hasCutAtTileEdge(geometry)) {
      unbuffered.add(sourceLayer);
    }
  }
  return unbuffered;
}

/**
 * Whether the lines and polygons of a source layer go on past the edges of the tile, in a buffer.
 * `features` are the converted features of a tile on a globe or in a projected view (see
 * `getTileFeaturesInLngLat`).
 */
export function hasTileBuffer(features: any[], sourceLayer?: string): boolean {
  return !tileContents.get(features)?.unbufferedSourceLayers.has(sourceLayer);
}

/**
 * The size of the cells, in degrees, that the polygons of a tile are cut into on a globe, or 0 for
 * none. `features` are the converted features of the tile, and `z` is its zoom level.
 */
export function getGlobeCellSize(features: any[], z: number): number {
  return tileContents.get(features)?.cellSize ?? getCellSize(z, getMaxGlobeStep(z));
}

/** The size of the cells of a tile, in degrees, for a step as a share of the tile's side. */
function getCellSize(z: number, maxStep: number): number {
  return z < MIN_LEVEL_WITHOUT_CELLS ? (360 / 2 ** z) * STEPS_PER_CELL * maxStep : 0;
}

/**
 * The feature of a tile that `converted` was made from for a view (see `getTileFeaturesInLngLat`), or
 * `undefined` if the tile has other features now.
 */
export function getSourceFeature(features: any[] | null, converted: any): any {
  for (const results of (features && geographicTiles.get(features)?.values()) || []) {
    const index = results.indexOf(converted);
    if (index >= 0) return features![index];
  }
  return undefined;
}

/**
 * Convert local features to longitude and latitude, for a kind of view. Keep the results of a tile
 * for each kind of view.
 */
export function getTileFeaturesInLngLat(
  features: any[],
  index: TileIndex,
  view: GeographicTileView = 'projected'
): any[] {
  const key = `${view}/${index.x}/${index.y}/${index.z}`;
  let cache = geographicTiles.get(features);
  if (!cache) {
    cache = new Map();
    geographicTiles.set(features, cache);
  }
  let converted = cache.get(key);
  if (!converted) {
    const createBudget = (maxStep: number): TileBudget => ({
      vertices: MAX_ADDED_VERTICES,
      cells: MAX_ADDED_CELLS,
      maxStep,
      cellSize: view === 'globe' ? getCellSize(index.z, maxStep) : 0
    });
    let budget = createBudget(view === 'globe' ? getMaxGlobeStep(index.z) : MAX_PROJECTED_STEP);
    const toLngLat = createLngLatConverter(index);
    const convertLine = (line: number[][], type: string): number[][] => {
      const {maxStep} = budget;
      const divided = view && !type.endsWith('Point') ? addVertices(line, maxStep, budget) : line;
      const result = divided.map(toLngLat);
      if (divided.length > line.length && type.endsWith('Polygon')) {
        setUndividedRing(result, {ring: line, maxStep});
        setLastVertex(result, toLngLat(getLastVertex(line)));
      }
      return result;
    };
    const worldRange = view === 'projected' ? getWorldRange(index) : null;
    const cut = (geometry: any) => {
      if (view === 'globe') return cutAtTileRange(geometry);
      return worldRange ? cutGeometry(geometry, worldRange) : geometry;
    };
    const convertGeometry = (source: any): any => {
      if (source?.type === 'GeometryCollection') {
        const geometries = source.geometries.map(convertGeometry);
        return {...source, geometries: geometries.filter((geometry: any) => geometry !== null)};
      }
      const geometry = source && cut(source);
      if (!geometry) return geometry;
      const {type} = geometry;
      const coordinates = convertLines(type, geometry.coordinates, convertLine);
      if (budget.cellSize && type.endsWith('Polygon')) {
        const polygons: number[][][][] = type === 'Polygon' ? [coordinates] : coordinates;
        for (const [outerRing] of polygons) countCells(outerRing, budget);
      }
      return {...geometry, coordinates};
    };
    const convertFeatures = () =>
      features.map(feature => ({...feature, geometry: convertGeometry(feature.geometry)}));
    converted = convertFeatures();
    if (view === 'globe') {
      // A step left whole would draw a chord through the ground. Take longer steps in all features. A step
      // as wide as the range of coordinates adds no vertices, and leaves at most 4 cells of a polygon.
      while (budget.isExceeded && budget.maxStep < MAX_COORDINATE - MIN_COORDINATE) {
        budget = createBudget(2 * budget.maxStep);
        converted = convertFeatures();
      }
    }
    if (view) {
      tileContents.set(converted, {
        cellSize: budget.cellSize,
        unbufferedSourceLayers: getUnbufferedSourceLayers(features)
      });
    }
    convertedTiles.set(converted, {features, index});
    // The expressions that read the geometry take that of the tile (see `bindTileGeometry`).
    setLocalTileFeatures(converted, features);
    cache.set(key, converted);
  }
  return converted;
}

/**
 * The vertices of a line or polygon that are in its tile, in the coordinates of the feature. MapLibre
 * GL JS draws a circle, and a kernel of a heatmap, at each of them, and a second one where a ring
 * closes. A vertex in the buffer of the tile belongs to the next tile.
 *
 * `tileFeatures` is the content of the tile that `feature` is from. For a result of
 * `getTileFeaturesInLngLat`, the vertices are those of the tile, without the ones added for the view.
 * `getPositions` selects the vertices of a geometry to test, by default all of them.
 */
export function getVerticesInTile(
  feature: any,
  tileFeatures: object,
  getPositions: (geometry: any) => any = geometry => geometry.coordinates
): number[][] {
  const tile = convertedTiles.get(tileFeatures);
  if (tile) {
    tile.sources ??= new Map(
      (tileFeatures as any[]).map((converted, index) => [converted, tile.features[index]])
    );
    feature = tile.sources.get(feature);
  }
  const vertices: number[][] = [];
  const addPositions = (coordinates: any): void => {
    if (typeof coordinates[0] !== 'number') {
      coordinates.forEach(addPositions);
      return;
    }
    const [x, y] = coordinates;
    if (x >= 0 && x < 1 && y >= 0 && y < 1) {
      vertices.push(tile ? convertPosition(coordinates, tile.index) : coordinates);
    }
  };
  addPositions((feature?.geometry && getPositions(feature.geometry)) ?? []);
  return vertices;
}

/** The longitude and latitude of a tile-local position. */
function convertPosition([x, y]: number[], index: TileIndex): number[] {
  const scale = 2 ** index.z;
  return mercatorWorldToLngLat([
    (MERCATOR_WORLD_SIZE * (index.x + x)) / scale,
    MERCATOR_WORLD_SIZE * (1 - (index.y + y) / scale)
  ]);
}
