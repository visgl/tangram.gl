// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The geometry that the `within` and `distance` expressions read: that of the feature in its tile,
// in tile units, with the index of the tile, as MapLibre GL JS passes it to them. Only the features
// of style layers with such an expression are given it.

type TileIndex = {x: number; y: number; z: number};
type Geometry = {type: string; coordinates?: any};
type TilePoint = {x: number; y: number};

/** MapLibre's tile extent. It rounds tile geometry to these units. */
const EXTENT = 8192;

/** The range that MapLibre clamps tile geometry to. */
const MIN_COORDINATE = -16384;
const MAX_COORDINATE = 16383;

/** The geometry of a feature for the style-spec expressions, converted when first read. */
export class TileGeometry {
  readonly index: TileIndex;
  private readonly getGeometry: () => Geometry | null | undefined;
  private points: TilePoint[][] | null = null;

  constructor(index: TileIndex, getGeometry: () => Geometry | null | undefined) {
    this.index = index;
    this.getGeometry = getGeometry;
  }

  /** The points, lines or rings of the feature, in tile units. */
  getPoints(): TilePoint[][] {
    this.points ||= getTilePoints(this.getGeometry());
    return this.points;
  }
}

/** The features in tile coordinates that an array of converted features was made from, in order. */
const localFeatures = new WeakMap<readonly unknown[], readonly any[]>();
/** The geometry of each feature. The features can belong to the app, so they are not changed. */
const tileGeometries = new WeakMap<object, TileGeometry>();
/** The feature that each copy was made from (see `setFeatureOrigin`). */
const featureOrigins = new WeakMap<object, object>();

/** Records that each of `converted` is the feature of `features` at its index, in other coordinates. */
export function setLocalTileFeatures(converted: readonly any[], features: readonly any[]): void {
  localFeatures.set(converted, features);
}

/**
 * Records that `copy` was made from `feature`, with a geometry or properties of its own, and
 * returns `copy`. Expressions read the geometry of the whole feature for it, as MapLibre does.
 */
export function setFeatureOrigin<T extends object>(copy: T, feature: object): T {
  featureOrigins.set(copy, feature);
  return copy;
}

/**
 * Gives `features` of tile `index` the geometry that expressions read, as it is now.
 * `getGeometry` gives it in tile-local coordinates (0 to 1), by default from the feature, or from
 * the feature it was converted from (see `setLocalTileFeatures`).
 */
export function bindTileGeometry(
  features: readonly any[],
  index: TileIndex,
  getGeometry: (feature: any) => Geometry | null | undefined = feature => feature.geometry
): void {
  const size = 2 ** index.z;
  // The copies of the world hold the same tiles.
  const tileIndex = {x: ((index.x % size) + size) % size, y: index.y, z: index.z};
  const sources = localFeatures.get(features) ?? features;
  features.forEach((feature, i) => {
    if (feature) {
      const source = sources[i];
      tileGeometries.set(feature, new TileGeometry(tileIndex, () => getGeometry(source)));
    }
  });
}

/** The geometry given with `bindTileGeometry` to a feature, or to the one it was made from. */
export function getTileGeometry(feature: object): TileGeometry | undefined {
  let current: object | undefined = feature;
  while (current) {
    const geometry = tileGeometries.get(current);
    if (geometry) {
      return geometry;
    }
    current = featureOrigins.get(current);
  }
  return undefined;
}

/** Whether a style value or a filter has an expression that reads the geometry of the feature. */
export function isReadingGeometry(value: unknown): boolean {
  if (!value || typeof value !== 'object') {
    return false;
  }
  if (!Array.isArray(value)) {
    // The options of a `format` section. A function has literals only.
    return !('stops' in value) && Object.values(value).some(isReadingGeometry);
  }
  const [operator] = value;
  if (operator === 'within' || operator === 'distance') {
    return true;
  }
  if (operator === 'literal') {
    return false;
  }
  // The first item in the array of a `semiliteral` is a value, not an operator.
  if (operator === 'semiliteral' && Array.isArray(value[1])) {
    return value[1].some(isReadingGeometry);
  }
  // The labels of `match` are literals: ["match", input, label, output, ..., fallback].
  return value.some(
    (item, i) =>
      !(operator === 'match' && i > 1 && i % 2 === 0 && i < value.length - 1) &&
      isReadingGeometry(item)
  );
}

function toTileUnits(value: number): number {
  return Math.min(MAX_COORDINATE, Math.max(MIN_COORDINATE, Math.round(value * EXTENT)));
}

function getTilePoints(geometry: Geometry | null | undefined): TilePoint[][] {
  const coordinates = geometry?.coordinates;
  if (!coordinates) {
    return [];
  }
  const toPoint = ([x, y]: number[]): TilePoint => ({
    x: toTileUnits(x),
    y: toTileUnits(y)
  });
  const toLine = (line: number[][]) => line.map(toPoint);
  switch (geometry.type) {
    case 'Point':
      return [[toPoint(coordinates)]];
    case 'MultiPoint':
      return coordinates.map((position: number[]) => [toPoint(position)]);
    case 'LineString':
      return [toLine(coordinates)];
    case 'MultiLineString':
      return coordinates.map(toLine);
    case 'Polygon':
      return getRings(coordinates.map(toLine));
    case 'MultiPolygon':
      return coordinates.flatMap((polygon: number[][][]) => getRings(polygon.map(toLine)));
    default:
      return [];
  }
}

/** The rings of a polygon wound as in a vector tile: `distance` tells the holes by their winding. */
function getRings(rings: TilePoint[][]): TilePoint[][] {
  return rings.map((ring, index) =>
    getSignedArea(ring) > 0 === (index === 0) ? ring : [...ring].reverse()
  );
}

function getSignedArea(ring: TilePoint[]): number {
  let area = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    area += (ring[j].x - ring[i].x) * (ring[i].y + ring[j].y);
  }
  return area;
}
