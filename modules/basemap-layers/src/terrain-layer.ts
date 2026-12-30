// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {
  Effect,
  FilterContext,
  Layer,
  LayerExtension,
  LayersList,
  PreRenderOptions,
  UpdateParameters,
  Viewport
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {SimpleMeshLayer} from '@deck.gl/mesh-layers';
import type {TileIndex} from '@loaders.gl/tiles/tileset-2d';
import type {Device} from '@luma.gl/core';
import {Matrix4} from '@math.gl/core/matrix';
import {
  DemTileLayer,
  getBorderedElevations,
  type DemNeighbors,
  type DemTile,
  type DemTileHeader,
  type DemTileLayerProps
} from './hillshade-layer';
import {isGlobeViewport} from './is-globe-viewport';
import {wrapLongitude} from './projected-tile-selection';
import {demAdapter} from './projected-tileset';
import {getHeightScale, isTerrainTileInCullRect, WORLD_EDGE_LATITUDE} from './terrain-culling';
import {
  getStyleZoom,
  isProjectedViewport,
  lngLatToMercatorWorld,
  MERCATOR_WORLD_SIZE
} from './projected-viewport';
import type {PlacementGround} from './label-placement';
import {isTileInBounds, type SourceTileBounds, WORLD_TILE_EXTENT} from './source-tiles';
import type {BasemapSource, ResolvedBasemapStyle} from './style-resolver';
import {
  getTileDistance,
  getTilesPerFrame,
  isTileInTile,
  TerrainCoverExtension,
  TerrainCoverUpdater,
  TerrainSurfaceExtension
} from './terrain-cover';
import {TerrainFogExtension, type TerrainFogExtensionProps} from './terrain-fog-extension';
import {NORTH_POLE_V, SOUTH_POLE_V, TerrainGlobeExtension} from './terrain-globe-extension';
import {TERRAIN_VISIBILITY_EXTENSION} from './terrain-visibility-extension';

/**
 * The style's root `terrain`, drawn as MapLibre GL JS draws it: the basemap on a 3D surface made
 * from the elevations of a `raster-dem` source, multiplied by `exaggeration`.
 *
 * The surface is a deck.gl `SimpleMeshLayer` per DEM tile, with `operation: 'terrain+draw'`. deck.gl's
 * `TerrainExtension` draws the other basemap layers into a texture of each tile (fills, lines,
 * rasters, hillshades) or moves them to the height of the surface (labels, circles, extrusions).
 * The surface takes its color only from that texture, as MapLibre's terrain has no color itself, and
 * the fog of the style's `sky` (see `TerrainFogExtension`).
 */

/** The style's terrain, with its `raster-dem` source. */
export type StyleTerrain = {
  /** The id of the `raster-dem` source. */
  sourceId: string;
  source: BasemapSource;
  /** The factor of the elevations, 1 by default. */
  exaggeration: number;
};

/**
 * The terrain of a style, or null when the style has no `terrain` or its `source` is not a
 * `raster-dem` source with tiles. MapLibre GL JS also draws the map flat then.
 */
export function getStyleTerrain(style: ResolvedBasemapStyle | null | undefined): StyleTerrain | null {
  const terrain = style?.terrain as {source?: unknown; exaggeration?: unknown} | null | undefined;
  if (!terrain || typeof terrain !== 'object' || typeof terrain.source !== 'string') {
    return null;
  }
  const source = style!.sources[terrain.source];
  if (source?.type !== 'raster-dem' || !source.tiles) {
    return null;
  }
  const {exaggeration} = terrain;
  return {
    sourceId: terrain.source,
    source,
    exaggeration:
      typeof exaggeration === 'number' && Number.isFinite(exaggeration) && exaggeration >= 0
        ? exaggeration
        : 1
  };
}

/** The most segments of a terrain tile's mesh along one side, as MapLibre's terrain mesh. */
const MAX_MESH_SEGMENTS = 128;

/** The circumference of the Web Mercator sphere, in meters. */
const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6378137;

/**
 * The lowest tile zoom whose mesh is drawn relative to the tile's center (deck.gl's
 * `lnglat-offsets`). An absolute longitude in a 32-bit float is off by up to 0.0000038° near 120°,
 * about 23 pixels at view zoom 22: a tile of zoom 10 has only about 140 such steps between its
 * mesh columns. deck.gl projects offsets with a second-order Taylor series around the origin,
 * whose error grows with the cube of the tile size: about 842 * 2^(viewZoom - 3 * tileZoom)
 * pixels. From zoom 10, the offsets are the more exact of the two at every view zoom.
 */
const OFFSET_MESH_MIN_ZOOM = 10;

/** A terrain tile's mesh, in the format of `SimpleMeshLayer`. */
export type TerrainMesh = {
  attributes: {
    /**
     * Longitude and latitude relative to `origin`, and exaggerated elevation in meters. Relative
     * positions keep in 32-bit floats the detail of a small tile.
     */
    POSITION: {value: Float32Array; size: 3};
    TEXCOORD_0: {value: Float32Array; size: 2};
  };
  indices: {value: Uint32Array; size: 1};
  /** The bounding box is relative to `origin`, as the positions. */
  header: {vertexCount: number; boundingBox: [number[], number[]]};
  /** The longitude, latitude and elevation that the positions are relative to. */
  origin: [number, number, number];
  /** The lowest and the highest elevation of the grid, without the skirt. */
  elevationRange: [min: number, max: number];
};

/**
 * The origin of the mesh of a tile (see `TerrainMesh`): the tile's center from
 * `OFFSET_MESH_MIN_ZOOM`, and longitude and latitude 0 below it.
 */
function getMeshOrigin(zoom: number, {west, south, east, north}: TileBox): [number, number] {
  return zoom >= OFFSET_MESH_MIN_ZOOM ? [(west + east) / 2, (north + south) / 2] : [0, 0];
}

/** The tile's box, in degrees. */
type TileBox = {west: number; south: number; east: number; north: number};

function latitudeToMercatorY(latitude: number): number {
  return Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360));
}

function mercatorYToLatitude(y: number): number {
  return (Math.atan(Math.sinh(y)) * 180) / Math.PI;
}

/** The DEM pixels between two grid points of a tile's mesh, and the squares on a side. */
function getMeshGrid(dim: number): {stride: number; segments: number} {
  const stride = Math.max(1, Math.ceil(dim / MAX_MESH_SEGMENTS));
  return {stride, segments: Math.ceil(dim / stride)};
}

/**
 * The exaggerated elevation of the mesh of a DEM tile (see `createTerrainMesh`) at a point of the
 * tile, given as shares of its sides from the north-west corner: the height of the triangle that shows
 * there, interpolated as the GPU interpolates it, linearly in Web Mercator.
 */
function getMeshElevation(mesh: TerrainMesh, dim: number, u: number, v: number): number {
  const {stride, segments} = getMeshGrid(dim);
  const side = segments + 1;
  // The square of the grid, and the point's place in it from its north-west corner.
  const cellAt = (pixel: number) => {
    const cell = Math.min(Math.max(Math.floor(pixel / stride), 0), segments - 1);
    const start = cell * stride;
    return {cell, t: (pixel - start) / (Math.min(start + stride, dim) - start)};
  };
  const {cell: column, t: s} = cellAt(u * dim);
  const {cell: row, t} = cellAt(v * dim);
  const positions = mesh.attributes.POSITION.value;
  const heightAt = (index: number) => positions[index * 3 + 2];
  const a = heightAt(row * side + column);
  const b = heightAt(row * side + column + 1);
  const c = heightAt((row + 1) * side + column);
  const d = heightAt((row + 1) * side + column + 1);
  // The square's two triangles, a-c-b and b-c-d, share the diagonal from b to c.
  return s + t <= 1 ? a + (b - a) * s + (c - a) * t : d + (c - d) * (1 - s) + (b - d) * (1 - t);
}

/**
 * The mesh of a DEM tile: a grid of at most `MAX_MESH_SEGMENTS` squares on each side, and a skirt
 * along its edges. Each grid point is at a corner of the DEM pixels, with the mean elevation of
 * the four pixels around it, as a texture filter samples it there. The pixels past the edges come
 * from the loaded neighbors (see `getBorderedElevations`), so that adjacent tiles of one zoom
 * share their edge points. The skirt hangs below the edges, and closes the gaps to tiles of
 * another zoom and to tiles without data. Rows are spaced evenly in Web Mercator, as the pixels of the tile are.
 * On a globe, the skirt along the edge of the world goes to the pole (see `TerrainGlobeExtension`).
 * The positions are relative to `origin`, a longitude and latitude (see `TerrainMesh`).
 */
export function createTerrainMesh(
  dem: DemTile,
  bbox: TileBox,
  exaggeration: number,
  getNeighbor: DemNeighbors = () => null,
  origin: readonly [number, number] = [0, 0]
): TerrainMesh {
  const {dim} = dem;
  const getElevation = getBorderedElevations(dem, getNeighbor);
  const {stride, segments} = getMeshGrid(dim);
  const pixels = Array.from({length: segments + 1}, (_, index) => Math.min(index * stride, dim));
  const lines = pixels.map(pixel => pixel / dim);
  const getMeanElevation = (pixelX: number, pixelY: number) =>
    (getElevation(pixelX - 1, pixelY - 1) +
      getElevation(pixelX, pixelY - 1) +
      getElevation(pixelX - 1, pixelY) +
      getElevation(pixelX, pixelY)) /
    4;
  const getHeight = (column: number, row: number) =>
    getMeanElevation(pixels[column], pixels[row]) * exaggeration;
  return createGridMesh(bbox, lines, lines, getHeight, origin);
}

/**
 * The mesh of the part of a DEM tile that a tile of a higher zoom covers. It has the grid lines of
 * `mesh`, the mesh of the DEM tile, and the same skirt. The surface is the same when the number of
 * squares on a side of the DEM tile is a power of two, as it is for the usual sizes.
 */
function createPartMesh(mesh: TerrainMesh, dim: number, demIndex: TileIndex, index: TileIndex, bbox: TileBox): TerrainMesh {
  const {stride, segments} = getMeshGrid(dim);
  const size = 2 ** (demIndex.z - index.z);
  const [startX, startY] = [index.x * size - demIndex.x, index.y * size - demIndex.y];
  const getLines = (start: number) => {
    const lines = Array.from({length: segments}, (_, line) => ((line * stride) / dim - start) / size);
    return [0, ...lines.filter(line => line > 1e-6 && line < 1 - 1e-6), 1];
  };
  const [columns, rows] = [getLines(startX), getLines(startY)];
  const getHeight = (column: number, row: number) =>
    getMeshElevation(mesh, dim, startX + columns[column] * size, startY + rows[row] * size);
  const skirtBottom = mesh.header.boundingBox[0][2];
  return createGridMesh(bbox, columns, rows, getHeight, getMeshOrigin(index.z, bbox), skirtBottom);
}

/**
 * A mesh with a grid of `columns` and `rows`, given as shares of the sides of the tile from its north-west
 * corner, and a skirt down to `skirtBottom` (see `createTerrainMesh`).
 */
function createGridMesh(
  {west, south, east, north}: TileBox,
  columns: number[],
  rows: number[],
  getHeight: (column: number, row: number) => number,
  [originLongitude, originLatitude]: readonly [number, number],
  skirtBottom?: number
): TerrainMesh {
  const [side, rowCount] = [columns.length, rows.length];
  const gridCount = side * rowCount;
  // The grid, then for each side of the tile one skirt point below each of its edge points.
  const vertexCount = gridCount + 2 * (side + rowCount);
  const positions = new Float32Array(vertexCount * 3);
  const texCoords = new Float32Array(vertexCount * 2);
  const northY = latitudeToMercatorY(north);
  const southY = latitudeToMercatorY(south);

  let minElevation = Infinity;
  let maxElevation = -Infinity;
  for (let row = 0; row < rowCount; row++) {
    const v = rows[row];
    const latitude = mercatorYToLatitude(northY + (southY - northY) * v) - originLatitude;
    for (let column = 0; column < side; column++) {
      const u = columns[column];
      const elevation = getHeight(column, row);
      minElevation = Math.min(minElevation, elevation);
      maxElevation = Math.max(maxElevation, elevation);
      const index = row * side + column;
      positions[index * 3] = west + (east - west) * u - originLongitude;
      positions[index * 3 + 1] = latitude;
      positions[index * 3 + 2] = elevation;
      texCoords[index * 2] = u;
      texCoords[index * 2 + 1] = v;
    }
  }

  const [columnSegments, rowSegments] = [side - 1, rowCount - 1];
  const indices = new Uint32Array((columnSegments * rowSegments + 2 * (columnSegments + rowSegments)) * 6);
  let offset = 0;
  for (let row = 0; row < rowSegments; row++) {
    for (let column = 0; column < columnSegments; column++) {
      const a = row * side + column;
      const b = a + 1;
      const c = a + side;
      const d = c + 1;
      indices.set([a, c, b, b, c, d], offset);
      offset += 6;
    }
  }

  // Deep enough to reach the surface of a neighbor of another zoom, and of a neighbor without data,
  // which is flat at sea level: below sea level and the tile, by a fifth of the tile width, as the
  // skirt of MapLibre GL JS.
  const skirtLength = (EARTH_CIRCUMFERENCE * Math.abs(east - west)) / 360 / 5;
  const lowest = skirtBottom ?? Math.min(minElevation, 0) - skirtLength;
  // The sides in order around the tile: the first grid point of each, the step to the next one, and the
  // number of squares.
  const sides = [
    {start: 0, step: 1, segments: columnSegments, poleV: north > WORLD_EDGE_LATITUDE ? NORTH_POLE_V : undefined},
    {start: columnSegments, step: side, segments: rowSegments},
    {start: gridCount - 1, step: -1, segments: columnSegments, poleV: south < -WORLD_EDGE_LATITUDE ? SOUTH_POLE_V : undefined},
    {start: gridCount - side, step: -side, segments: rowSegments}
  ];
  let index = gridCount;
  for (const {start, step, segments, poleV} of sides) {
    for (let i = 0; i <= segments; i++, index++) {
      const gridIndex = start + i * step;
      positions[index * 3] = positions[gridIndex * 3];
      positions[index * 3 + 1] = positions[gridIndex * 3 + 1];
      positions[index * 3 + 2] = lowest;
      texCoords[index * 2] = texCoords[gridIndex * 2];
      texCoords[index * 2 + 1] = poleV ?? texCoords[gridIndex * 2 + 1];
      if (i < segments) {
        // The front faces point outward, as those of the grid point up.
        const next = gridIndex + step;
        indices.set([gridIndex, next, index, next, index + 1, index], offset);
        offset += 6;
      }
    }
  }

  return {
    attributes: {
      POSITION: {value: positions, size: 3},
      TEXCOORD_0: {value: texCoords, size: 2}
    },
    indices: {value: indices, size: 1},
    header: {
      vertexCount,
      boundingBox: [
        [west - originLongitude, south - originLatitude, lowest],
        [east - originLongitude, north - originLatitude, maxElevation]
      ]
    },
    origin: [originLongitude, originLatitude, 0],
    elevationRange: [minElevation, maxElevation]
  };
}

/** The mesh of a DEM tile, with the neighbors and the exaggeration it was made with. */
const terrainMeshes = new WeakMap<DemTile, {key: string; mesh: TerrainMesh}>();

/** Props of a `TerrainTileLayer`. */
export type TerrainTileLayerProps = DemTileLayerProps & {
  /** The factor of the elevations. */
  exaggeration: number;
  /** The `bounds` of the DEM source (see `getSourceTileBounds`): no tiles load outside them. */
  sourceBounds?: SourceTileBounds | null;
  /**
   * Whether something can show through the draped layers or the fog (default `true`): then each mesh
   * draws its depth first (see `renderMesh`).
   */
  translucent?: boolean;
} & TerrainFogExtensionProps;

const SINGLE_INSTANCE = [0];

/** The mesh of a flat tile: a grid at sea level, with enough squares to follow the curve of a globe. */
function createFlatMesh(zoom: number, bbox: TileBox): TerrainMesh {
  const dim = Math.max(MAX_MESH_SEGMENTS >> zoom, 16);
  const dem = {dim, elevations: new Float32Array(dim ** 2)};
  return createTerrainMesh(dem, bbox, 0, undefined, getMeshOrigin(zoom, bbox));
}

/**
 * A tile of the surface that is not a DEM tile, and the ids of the views that draw it. It has no layers
 * when the props changed after they were made.
 */
type ViewTile = {
  mesh: TerrainMesh;
  /** The mesh of the DEM tile that this tile is a part of, or null for a tile at sea level. */
  demMesh: TerrainMesh | null;
  layers: Layer[] | null;
  viewIds: Set<string>;
};

/** The mesh of a part of a DEM tile, and that of the DEM tile. */
type PartMesh = {mesh: TerrainMesh; demMesh: TerrainMesh};

/**
 * The size in pixels of the parts that a DEM tile is divided into: 512, as the terrain tiles of
 * MapLibre GL JS. deck.gl draws the draped layers into a texture for each tile of the surface. It
 * then has 1.4 to 2.8 pixels for each pixel of the view. The small rest is for a view at exactly half
 * a zoom level: with 512, its tiles would get, and keep, textures with half of these pixels.
 */
const VIEW_TILE_SIZE = 512.001;

/** The mesh of a DEM tile that a view draws. */
type DrawnMesh = {tile: DemTileHeader; mesh: TerrainMesh};

/** Counts the grounds of all terrains (see `PlacementGround`). */
let groundRevisions = 0;

/**
 * Reads the highest of the exaggerated elevations of `tiles` at a longitude and latitude, or null
 * outside them. deck.gl's height map, which moves the labels, has this elevation while a tile of a lower
 * zoom draws below its children. At each zoom level, one tile can be at a place: the number of tiles does
 * not change the time of a read.
 */
function createElevationReader(tiles: DrawnMesh[]): PlacementGround['getElevation'] {
  /** The meshes of each zoom level, by the number of the tile in its level. */
  const levels = new Map<number, Map<number, {mesh: TerrainMesh; dim: number}>>();
  for (const {tile, mesh} of tiles) {
    const {x, y, z} = tile.index;
    const count = 2 ** z;
    const level = levels.get(z) ?? new Map();
    level.set(y * count + (((x % count) + count) % count), {mesh, dim: (tile.content as DemTile).dim});
    levels.set(z, level);
  }
  return (longitude, latitude) => {
    const u = (wrapLongitude(longitude) + 180) / 360;
    const v = 0.5 - latitudeToMercatorY(latitude) / (2 * Math.PI);
    let highest: number | null = null;
    // The edges of the world in the north and south are 0 and 1, with the rounding of the numbers.
    if (v > -1e-9 && v < 1 + 1e-9) {
      for (const [z, level] of levels) {
        const count = 2 ** z;
        const x = Math.floor(u * count);
        const y = Math.min(Math.max(Math.floor(v * count), 0), count - 1);
        const surface = level.get(y * count + x);
        if (surface) {
          const elevation = getMeshElevation(surface.mesh, surface.dim, u * count - x, v * count - y);
          highest = Math.max(highest ?? elevation, elevation);
        }
      }
    }
    return highest;
  };
}

/**
 * The exaggerated elevation of the displayed surface at a longitude and latitude, from the mesh of
 * the loaded DEM tile of the highest zoom there (`tiles` sorted by zoom, highest first). 0
 * without a tile. A repeated map gives longitudes past 180°.
 */
function getSurfaceElevation(
  tiles: DrawnMesh[],
  mapLongitude: number,
  latitude: number
): number {
  const longitude = wrapLongitude(mapLongitude);
  for (const {tile, mesh} of tiles) {
    const bbox = tile.bbox as TileBox;
    const {west, south, east, north} = bbox;
    if (longitude >= west && longitude <= east && latitude >= south && latitude <= north) {
      const northY = latitudeToMercatorY(north);
      const v = (northY - latitudeToMercatorY(latitude)) / (northY - latitudeToMercatorY(south));
      return getMeshElevation(mesh, (tile.content as DemTile).dim, (longitude - west) / (east - west), v);
    }
  }
  return 0;
}

/**
 * The part of a ray between two heights in meters, at the scale of the view's center, as shares of its
 * length from `start` to `end` in common space. Null when the ray does not reach these heights.
 */
function getRayRange(
  viewport: Viewport,
  [start, end]: [number[], number[]],
  heights: [bottom: number, top: number]
): [number, number] | null {
  let crossings: number[];
  if (isGlobeViewport(viewport)) {
    const direction = end.map((value, axis) => value - start[axis]);
    const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const [a, b] = [direction, start].map(vector => dot(vector, direction));
    /** Where the ray enters and leaves the sphere at a height, or NaN where it does not meet it. */
    const [ground, sky] = heights.map(height => {
      const radius = Math.hypot(...viewport.projectPosition([0, 0, height]));
      const root = Math.sqrt(b * b - a * (dot(start, start) - radius * radius));
      return [(-b - root) / a, (-b + root) / a];
    });
    crossings = [sky[0], Number.isNaN(ground[0]) ? sky[1] : ground[0]];
  } else {
    const {unitsPerMeter} = viewport.distanceScales;
    crossings = heights
      .map(height => (height * unitsPerMeter[2] - start[2]) / (end[2] - start[2]))
      .sort((a, b) => a - b);
  }
  const range: [number, number] = [Math.max(crossings[0], 0), Math.min(crossings[1], 1)];
  return range[0] <= range[1] ? range : null;
}

/**
 * The part of a tile that `tiles` do not cover: the tile itself, nothing, or the largest tiles in it
 * around those of `tiles`.
 */
function getUncoveredTiles({x, y, z}: TileIndex, tiles: TileIndex[]): TileIndex[] {
  if (tiles.some(tile => isTileInTile({x, y, z}, tile))) {
    return [];
  }
  const inside = tiles.filter(tile => isTileInTile(tile, {x, y, z}));
  if (!inside.length) {
    return [{x, y, z}];
  }
  return [0, 1, 2, 3].flatMap(child =>
    getUncoveredTiles({x: 2 * x + (child % 2), y: 2 * y + (child >> 1), z: z + 1}, inside)
  );
}

/** A flat tile, or a part of a DEM tile. */
type SurfaceTile = {
  index: TileIndex;
  /** The DEM tile that the tile is a part of. A flat tile has none. */
  demTile?: DemTileHeader;
};

/** The tiles that make the surface of a view. */
type ViewSurface = {
  tiles: SurfaceTile[];
  /** The DEM tiles that draw with their own mesh. */
  wholeTiles: DemTileHeader[];
  /** The DEM tiles that draw in parts. */
  dividedTiles: DemTileHeader[];
  /** The ids of the tiles that stay until a later frame replaces them. */
  waitingIds?: Set<string>;
};

/** The id of the `tile` of the layers of a flat tile or a part. */
function getViewTileId({x, y, z}: TileIndex): string {
  return `view-${z}-${x}-${y}`;
}

/**
 * The surface that a view draws in this frame: a step from the `shown` one to the `next` one. A view
 * that comes to the next zoom level needs up to 50 new tiles, each with a new mesh and a new cover.
 * So each frame replaces only some of the shown tiles by the smaller tiles in them, from the center of
 * the view outward. All other new tiles come at once.
 */
function getSurfaceStep(shown: ViewSurface | undefined, next: ViewSurface, viewport: Viewport): ViewSurface {
  if (!shown || !next.tiles.length) {
    return next;
  }
  const {tiles, wholeTiles, dividedTiles} = next;
  const nextIds = new Set(tiles.map(({index}) => getViewTileId(index)));
  const shownTiles: {index: TileIndex; wholeTile?: DemTileHeader}[] = [
    ...shown.tiles.filter(({index}) => !nextIds.has(getViewTileId(index))),
    ...shown.wholeTiles.map(wholeTile => ({index: wholeTile.index, wholeTile}))
  ];
  const groups = shownTiles
    .map(({index, wholeTile}) => ({
      index,
      wholeTile,
      distance: getTileDistance(viewport, index),
      newTiles: tiles.filter(tile => isTileInTile(tile.index, index))
    }))
    .filter(({index, wholeTile, newTiles}) => {
      const demTile = newTiles[0]?.demTile;
      const hasSameGround = demTile
        ? demTile.index.z <= index.z
        : !wholeTiles.some(whole => isTileInTile(whole.index, index));
      return (
        newTiles.length > 0 &&
        newTiles.every(tile => tile.index.z <= index.z + 1 && tile.demTile === demTile) &&
        hasSameGround &&
        (!wholeTile || wholeTile === demTile)
      );
    })
    .sort((a, b) => a.distance - b.distance);
  let newCount = 0;
  const nextGroup = groups.findIndex(({newTiles}, group) => {
    newCount += newTiles.length;
    return group > 0 && newCount > getTilesPerFrame(tiles.length);
  });
  if (nextGroup < 0) {
    return next;
  }
  const waiting = groups.slice(nextGroup);
  const laterTiles = new Set(waiting.flatMap(({newTiles}) => newTiles));
  const keptTiles = waiting.filter(({wholeTile}) => !wholeTile);
  const keptWholeTiles = waiting.flatMap(({wholeTile}) => wholeTile ?? []);
  return {
    tiles: [
      ...tiles.filter(tile => !laterTiles.has(tile)),
      ...keptTiles.map(({index, newTiles}) => ({index, demTile: newTiles[0].demTile}))
    ],
    wholeTiles: [...wholeTiles, ...keptWholeTiles],
    dividedTiles: dividedTiles.filter(tile => !keptWholeTiles.includes(tile)),
    waitingIds: new Set([...keptTiles.map(({index}) => getViewTileId(index)), ...keptWholeTiles.map(({id}) => id)])
  };
}

/** Whether `bounds` hold the whole Web Mercator world: the tiles in its corners, at any zoom of a view. */
function isWorldBounds(bounds: SourceTileBounds): boolean {
  const z = 24;
  const last = 2 ** z - 1;
  return isTileInBounds({x: 0, y: 0, z}, bounds) && isTileInBounds({x: last, y: last, z}, bounds);
}

/** Shared by all meshes, so that deck.gl does not see their extensions change. */
const SURFACE_EXTENSIONS = [
  new TerrainFogExtension(),
  new TerrainGlobeExtension(),
  new TerrainSurfaceExtension()
];

/**
 * Only the faces toward the camera, as in MapLibre: the far side of a globe does not show through
 * translucent layers.
 */
const SURFACE_PARAMETERS = {
  depthWriteEnabled: true,
  depthCompare: 'less-equal',
  cullMode: 'back'
} as const;

/**
 * The props of a mesh of the surface, which shows the draped layers and no color of its own, and
 * the fog of a `sky`.
 */
function getSurfaceMeshProps(mesh: TerrainMesh, {sky, fogOnEmptyGround}: TerrainFogExtensionProps) {
  const {origin} = mesh;
  return {
    data: SINGLE_INSTANCE,
    mesh,
    // The positions are longitudes, latitudes and meters, on a map and on a globe: absolute, or
    // relative to the origin of the mesh (see `getMeshOrigin`).
    _instanced: false,
    ...(origin[0] || origin[1]
      ? {coordinateSystem: 'lnglat-offsets', coordinateOrigin: origin}
      : {coordinateSystem: 'lnglat'}),
    getPosition: () => [0, 0, 0],
    // `terrain+draw` lays the draped layers over the color of the surface, which is transparent.
    // With `terrain` alone, deck.gl applies their opacity two times on WebGL, and ends the shader
    // before the fog on WebGPU.
    operation: 'terrain+draw',
    getColor: [0, 0, 0, 0],
    // The draped layers have their own shading, as in MapLibre, and their own opacity.
    material: {unlit: true},
    opacity: 1,
    extensions: SURFACE_EXTENSIONS,
    sky,
    fogOnEmptyGround,
    // The draped layers receive deck.gl shadows at sea level: the surface above would shade them all.
    shadowEnabled: false,
    // The surface has no features of its own: the draped layers are picked.
    pickable: false,
    parameters: SURFACE_PARAMETERS
  } as const;
}

/**
 * The terrain surface of a style: one mesh per tile of its `raster-dem` source, whose decoded tiles
 * it shares with the source's `hillshade` and `color-relief` layers (see `DemTileLayer`), and flat
 * tiles where a view has no such mesh. Above the `maxzoom` of the source, a view divides the DEM tiles
 * into tiles of its own zoom. Each mesh is a deck.gl terrain layer (see `getSurfaceMeshProps`): it
 * shows the basemap layers that have `TerrainExtension`, and no color of its own.
 */
export class TerrainTileLayer extends DemTileLayer<TerrainTileLayerProps> {
  static layerName = 'TerrainTileLayer';
  static defaultProps = {
    ...DemTileLayer.defaultProps,
    exaggeration: {type: 'number', value: 1},
    sourceBounds: {type: 'array', value: null, optional: true, compare: true},
    translucent: {type: 'boolean', value: true},
    ...TerrainFogExtension.defaultProps
  };

  declare state: DemTileLayer['state'] & {
    /** The ground of each view (see `getPlacementGround`). */
    placementGrounds?: Map<string, {tiles: DrawnMesh[]; ground: PlacementGround}>;
    /** The flat tiles and the parts of DEM tiles, by the `id` of the `tile` of their layers. */
    viewTiles?: Map<string, ViewTile>;
    /** The surfaces by the id of their view. */
    viewSurfaces?: Map<string, ViewSurface>;
    /**
     * The meshes of the parts by their id: those that the current update uses, and those of the last one.
     * A DEM tile can have thousands of parts.
     */
    partMeshes?: [current: Map<string, PartMesh>, last?: Map<string, PartMesh>];
    coverUpdater?: TerrainCoverUpdater;
  };

  updateState(params: UpdateParameters<this>): void {
    const {propsOrDataChanged, updateTriggersChanged} = params.changeFlags;
    if (propsOrDataChanged || updateTriggersChanged) {
      // The layers are made again with the new props, as deck.gl does with those of the DEM tiles. The
      // meshes stay: another mesh would make the model of a layer again.
      this.state.viewTiles?.forEach(tile => {
        tile.layers = null;
      });
    }
    super.updateState(params);
    this.state.coverUpdater ??= new TerrainCoverUpdater(this);
    this.state.coverUpdater.update();
  }

  finalizeState(): void {
    super.finalizeState();
    this.state.coverUpdater?.finalize();
  }

  /**
   * The meshes of the DEM tiles, or of their parts, and flat tiles where a view has no such mesh:
   * while DEM tiles load, where they fail or have no data, below the source's `minzoom` and outside
   * its `bounds`. MapLibre GL JS also draws the map flat there. Without a surface, deck.gl would not
   * draw the draped layers at all.
   */
  renderLayers(): Layer | null | LayersList {
    const demLayers = super.renderLayers();
    if (!this.state.tileset || !Array.isArray(demLayers)) {
      return demLayers;
    }
    const layers = ([demLayers, this.renderViewTiles()] as LayersList).flat(3) as (Layer | null)[];
    // The depth of all meshes comes before their colors (see `renderMesh`).
    const isDepthLayer = (layer: Layer | null) => layer?.props.operation === 'draw';
    return [...layers.filter(isDepthLayer), ...layers.filter(layer => !isDepthLayer(layer))];
  }

  /**
   * The flat tiles and the parts of DEM tiles of all views. The flat tiles need no request, so that a
   * view has a surface from its first frame.
   */
  private renderViewTiles(): Layer[] {
    const {layerManager, viewport: currentViewport} = this.context;
    const {viewTiles: previousTiles, viewSurfaces: previousSurfaces} = this.state;
    const viewTiles = new Map<string, ViewTile>();
    const viewSurfaces = new Map<string, ViewSurface>();
    this.state.partMeshes = [new Map(), this.state.partMeshes?.[0]];
    for (const viewport of layerManager?.getViewports() ?? [currentViewport]) {
      const viewId = viewport.id || 'default';
      const surface = getSurfaceStep(previousSurfaces?.get(viewId), this.getViewSurface(viewport), viewport);
      viewSurfaces.set(viewId, surface);
      for (const {index, demTile} of surface.tiles) {
        // A part has the id of the flat tile that it replaces: its texture stays.
        const id = getViewTileId(index);
        let viewTile = viewTiles.get(id);
        if (!viewTile) {
          const previous = previousTiles?.get(id);
          viewTile = {...this.renderViewTile(id, index, viewport, demTile, previous), viewIds: new Set()};
          viewTiles.set(id, viewTile);
        }
        viewTile.viewIds.add(viewId);
      }
    }
    this.state.viewTiles = viewTiles;
    this.state.viewSurfaces = viewSurfaces;
    const waitingIds = [...viewSurfaces.values()].flatMap(surface => [...(surface.waitingIds ?? [])]);
    this.state.coverUpdater?.redrawOldCovers(new Set(waitingIds));
    return [...viewTiles.values()].flatMap(({layers}) => layers!);
  }

  private renderViewTile(
    id: string,
    index: TileIndex,
    viewport: Viewport,
    demTile?: DemTileHeader,
    previous?: ViewTile
  ): Omit<ViewTile, 'viewIds'> {
    const demMesh = demTile ? this.getDrawnMesh(demTile) : null;
    const hasSameMesh = previous?.demMesh === demMesh;
    if (previous?.layers && hasSameMesh) {
      return previous;
    }
    const bbox = this.getTileBox(index, viewport);
    const {west, south, east, north} = bbox;
    // As the tiles of a tileset: deck.gl draws the draped layers for the whole box of a tile.
    const tile = {id, index, bbox, boundingBox: [[west, south], [east, north]]};
    const mesh = hasSameMesh
      ? previous!.mesh
      : demTile ? this.getPartMesh(demTile, index, viewport) : createFlatMesh(index.z, bbox);
    const layers = this.renderMesh({...this.getSubLayerProps({id}), _offset: 0, tile}, mesh);
    return {mesh, demMesh, layers};
  }

  private getTileBox(index: TileIndex, viewport: Viewport): TileBox {
    const {tileSize} = this.props;
    return demAdapter.getTileBoundingBox({viewState: viewport, tileSize}, index) as TileBox;
  }

  /** The mesh in the layer of a DEM tile, or null when the tile has no layer. */
  private getDrawnMesh(tile: DemTileHeader): TerrainMesh | null {
    const layer = this.state.tileLayers.get(tile.id)?.[0];
    return layer ? (layer.props as unknown as {mesh: TerrainMesh}).mesh : null;
  }

  /** The mesh of a part of a DEM tile. It is kept until an update does not use it. */
  private getPartMesh(demTile: DemTileHeader, index: TileIndex, viewport: Viewport): TerrainMesh {
    const demMesh = this.getDrawnMesh(demTile)!;
    if (index.z === demTile.index.z) {
      return demMesh;
    }
    const [current, last] = this.state.partMeshes!;
    const id = getViewTileId(index);
    let part = current.get(id) ?? last?.get(id);
    if (part?.demMesh !== demMesh) {
      const {dim} = demTile.content as DemTile;
      part = {mesh: createPartMesh(demMesh, dim, demTile.index, index, this.getTileBox(index, viewport)), demMesh};
    }
    current.set(id, part);
    return part.mesh;
  }

  /**
   * The surface that a view needs: the meshes of the DEM tiles, and flat tiles in the parts of the view
   * where no such mesh shows. A view divides the DEM tiles into parts where they are larger than usual,
   * above the `maxzoom` of the source. The texture of a whole tile has too few pixels there.
   */
  private getViewSurface(viewport: Viewport): ViewSurface {
    const view = this.state.tilesetViews.get(viewport.id || 'default');
    if (!view) {
      return {tiles: [], wholeTiles: [], dividedTiles: []};
    }
    const {sourceBounds, tileSize, maxZoom} = this.props;
    const demZoom = getStyleZoom(viewport) + Math.log2(512 / tileSize);
    const hasMesh = (tile: DemTileHeader) => Boolean(this.getDrawnMesh(tile));
    // A world extent keeps the zoom-0 tiles when the view zooms out below zoom 0, for example a
    // whole globe. Without it, no tile is selected there and the draped basemap has no surface.
    const options = {viewState: viewport, minZoom: 0, extent: WORLD_TILE_EXTENT};
    const demTiles = view.visibleTiles.filter(hasMesh);
    if (typeof maxZoom !== 'number' || demZoom <= maxZoom + 0.5) {
      const isCovered = Boolean(view.selectedTiles?.length && view.selectedTiles.every(hasMesh));
      if (isCovered && (!sourceBounds || isWorldBounds(sourceBounds))) {
        return {tiles: [], wholeTiles: demTiles, dividedTiles: []};
      }
      const meshIndexes = demTiles.map(tile => tile.index);
      const tiles = demAdapter
        .getTileIndices({...options, tileSize, maxZoom: maxZoom ?? undefined})
        .flatMap(index => getUncoveredTiles(index, meshIndexes))
        .map(index => ({index}));
      return {tiles, wholeTiles: demTiles, dividedTiles: []};
    }
    // High ground shows in front of the ground at sea level.
    const heights = demTiles.flatMap(tile => this.getDrawnMesh(tile)!.elevationRange);
    const zRange: [number, number] = [Math.min(0, ...heights), Math.max(0, ...heights)];
    const indexes = demAdapter.getTileIndices({...options, tileSize: VIEW_TILE_SIZE, zRange});
    // Far from the camera, a tile of the view can be larger than a DEM tile.
    const isDivided = ({index: {x, y, z}}: DemTileHeader) =>
      !indexes.some(index => index.z < z && isTileInTile({x, y, z}, index));
    const dividedTiles = demTiles.filter(isDivided).sort((a, b) => b.index.z - a.index.z);
    const wholeTiles = demTiles.filter(tile => !isDivided(tile));
    const wholeIndexes = wholeTiles.map(tile => tile.index);
    const {x, y, width, height} = viewport;
    const tiles = indexes.flatMap((index): SurfaceTile[] => {
      const demTile = dividedTiles.find(tile => isTileInTile(index, tile.index));
      if (!demTile) {
        return getUncoveredTiles(index, wholeIndexes).map(uncovered => ({index: uncovered}));
      }
      // The skirt shows down to the ground beside the tile, which is not below `zRange`.
      const {west, south, east, north} = this.getTileBox(index, viewport);
      const [, maxElevation] = this.getPartMesh(demTile, index, viewport).elevationRange;
      const box: [number[], number[]] = [[west, south, zRange[0]], [east, north, maxElevation]];
      // The test is for the plane of a map. On a globe, it can remove tiles that show.
      return isGlobeViewport(viewport) || isTerrainTileInCullRect(viewport, {x, y, width, height}, box)
        ? [{index, demTile}]
        : [];
    });
    return {tiles, wholeTiles, dividedTiles};
  }

  filterSubLayer(context: FilterContext): boolean {
    const {layer, viewport, cullRect} = context;
    const {tile, mesh} = layer.props as unknown as {tile: {id: string}; mesh: TerrainMesh};
    const viewId = viewport.id || 'default';
    const viewTile = this.state.viewTiles?.get(tile.id);
    // deck.gl culls a tile by its box at elevation 0. A raised mesh shows above that box on a
    // pitched view, and a pick there would miss the draped layers. The mesh's own elevations
    // are used, as deck.gl's `TerrainLayer` does with `zRange`.
    const pickRect = isProjectedViewport(viewport) ? undefined : cullRect;
    const isInView = viewTile
      ? viewTile.viewIds.has(viewId)
      : !this.state.viewSurfaces?.get(viewId)?.dividedTiles.some(({id}) => id === tile.id) &&
        super.filterSubLayer(pickRect ? {...context, cullRect: undefined} : context);
    if (!isInView || !pickRect) {
      return isInView;
    }
    const {origin, header} = mesh;
    const boundingBox = header.boundingBox.map(corner => corner.map((value, axis) => value + origin[axis]));
    return isTerrainTileInCullRect(viewport, pickRect, boundingBox as [number[], number[]]);
  }

  /**
   * The point of the surface at a pixel of `viewport` (relative to the viewport): longitude,
   * latitude and exaggerated elevation, or null when the pixel shows no ground. deck.gl unprojects a
   * picked pixel at elevation 0, which is not where a draped feature shows on raised terrain.
   */
  unprojectOnSurface(viewport: Viewport, [x, y]: readonly number[]): number[] | null {
    // The meshes that show: the ray meets them, not the DEM pixels.
    const tiles = this.getDrawnMeshes(viewport);
    // The range of the heights of the meshes, at the scale of the view's center.
    let top = 1;
    let bottom = -1;
    for (const {tile, mesh} of tiles) {
      const {south, north} = tile.bbox as TileBox;
      const scale = Math.max(...[south, north].map(latitude => getHeightScale(viewport, latitude)));
      const [min, max] = mesh.elevationRange;
      top = Math.max(top, (max + 1) * scale);
      bottom = Math.min(bottom, (min - 1) * scale);
    }
    // What the view draws at the pixel is between the near and the far plane.
    const unprojectionMatrix = new Matrix4(viewport.pixelUnprojectionMatrix);
    const [start, end] = [-1, 1].map(depth => [...unprojectionMatrix.transformAsPoint([x, y, depth])]);
    const range = getRayRange(viewport, [start, end], [bottom, top]);
    if (!range) {
      return null;
    }
    /** The longitude, the latitude and the elevation of a point of the ray. */
    const pointAt = (share: number): number[] =>
      viewport.unprojectPosition(start.map((value, axis) => value + (end[axis] - value) * share));
    const isAboveSurface = (share: number): boolean => {
      const [longitude, latitude, elevation] = pointAt(share);
      return elevation > getSurfaceElevation(tiles, longitude, latitude);
    };
    const [from, to] = range;
    let steps = 128;
    const finestTile = tiles[0]?.tile;
    if (finestTile) {
      // The mesh grid is in Web Mercator. Step by at most about a cell of the finest tile
      // so a pitched ray can meet a narrow ridge. Cap the work for rays near the horizon.
      const [fromPoint, toPoint] = [from, to].map(share => lngLatToMercatorWorld(pointAt(share)));
      const distance = Math.hypot(toPoint[0] - fromPoint[0], toPoint[1] - fromPoint[1]);
      const cellSize = MERCATOR_WORLD_SIZE / (2 ** finestTile.index.z * MAX_MESH_SEGMENTS);
      steps = Math.min(4096, Math.max(steps, Math.ceil(distance / cellSize)));
    }
    // Walk from the camera to the first point under the surface, then halve the step before it. Above
    // the horizon, the ray goes up: the near slope of a mountain comes first there too.
    let above = NaN;
    for (let step = 0; step <= steps; step++) {
      let below = from + ((to - from) * step) / steps;
      if (isAboveSurface(below)) {
        above = below;
      } else if (!Number.isNaN(above)) {
        for (let i = 0; i < 24; i++) {
          const middle = (above + below) / 2;
          if (isAboveSurface(middle)) above = middle;
          else below = middle;
        }
        return pointAt((above + below) / 2);
      }
    }
    return null;
  }

  /** The meshes that a view draws, highest zoom first: a cached tile of another zoom has other heights. */
  private getDrawnMeshes(viewport: Viewport): DrawnMesh[] {
    // One lookup of the loaded tiles serves all meshes.
    const loaded = this.getLoadedDemTiles();
    const view = this.state.tilesetViews?.get(viewport.id || 'default');
    return (this.state.tileset?.tiles || [])
      .filter(tile => tile.contentReady && tile.content && (!view || view.isTileVisible(tile)))
      .sort((a, b) => b.index.z - a.index.z)
      .map(tile => ({tile, mesh: this.getTileMesh(tile, tile.content as DemTile, loaded)}));
  }

  /** The ground that the labels of a view stand on, for their placement (see `LabelPlacement`). */
  getPlacementGround(viewport: Viewport): PlacementGround {
    const {tilesetViews} = this.state;
    const grounds = (this.state.placementGrounds ||= new Map());
    const id = viewport.id || 'default';
    const tiles = this.getDrawnMeshes(viewport);
    let entry = grounds.get(id);
    if (entry?.tiles.length !== tiles.length || tiles.some(({mesh}, i) => mesh !== entry!.tiles[i].mesh)) {
      const ground = {
        revision: `${++groundRevisions}`,
        getElevation: createElevationReader(tiles)
      };
      entry = {tiles, ground};
      grounds.set(id, entry);
      for (const viewId of grounds.keys()) {
        if (viewId !== id && !tilesetViews?.has(viewId)) {
          grounds.delete(viewId);
        }
      }
    }
    return entry.ground;
  }

  /**
   * The mesh of a loaded DEM tile, with its loaded neighbors and the current exaggeration.
   * `loaded` is the lookup of `getLoadedDemTiles`, which a caller can share between tiles.
   */
  private getTileMesh(
    tile: DemTileHeader,
    dem: DemTile,
    loaded: Map<string, DemTile> = this.getLoadedDemTiles()
  ): TerrainMesh {
    const {exaggeration} = this.props;
    const {getNeighbor, key: neighborKey} = this.getDemNeighbors(tile, loaded);
    const key = `${neighborKey}:${exaggeration}`;
    // Kept with the decoded tile: a tile is meshed again only when a neighbor loads.
    let cached = terrainMeshes.get(dem);
    if (cached?.key !== key) {
      const bbox = tile.bbox as TileBox;
      const origin = getMeshOrigin(tile.index.z, bbox);
      cached = {key, mesh: createTerrainMesh(dem, bbox, exaggeration, getNeighbor, origin)};
      terrainMeshes.set(dem, cached);
    }
    return cached.mesh;
  }

  /** The mesh of a DEM tile. Flat tiles take the place of a tile that failed or has no data. */
  renderSubLayers(props: any): Layer[] | null {
    const dem = props.data as DemTile | null;
    return dem && this.renderMesh(props, this.getTileMesh(props.tile as DemTileHeader, dem));
  }

  /**
   * The layer of a mesh. Where the draped layers or the fog are translucent, the surface behind would show
   * through them: the far slope of a mountain, and the skirts of other tiles, which are inside a globe.
   * There, a layer with the same mesh writes only the depth, before the colors of all meshes: only the
   * closest surface of a pixel gets a color.
   *
   * deck.gl draws the copies of the world of a repeated map one after the other. So at the
   * antimeridian, a skirt of the copy behind can still show through.
   */
  private renderMesh(props: any, mesh: TerrainMesh): Layer[] {
    const meshProps = {...props, ...getSurfaceMeshProps(mesh, this.props)};
    const layer = new SimpleMeshLayer(meshProps);
    if (!this.props.translucent) {
      return [layer];
    }
    // The same shaders and depth bias give the same depth.
    const depthProps = {id: `${props.id}-depth`, operation: 'draw', parameters: {...SURFACE_PARAMETERS, colorMask: 0}};
    return [new SimpleMeshLayer({...meshProps, ...depthProps}), layer];
  }
}

/** One extension for every draped layer, so that deck.gl does not see their extensions change. */
const TERRAIN_EXTENSION = new TerrainExtension();
const TERRAIN_COVER_EXTENSION = new TerrainCoverExtension();

/**
 * Whether one of the extensions of a layer lets the layer draw on a terrain. The application can have
 * another copy of deck.gl's extensions, so the name counts, not the class.
 */
export function hasTerrainExtension(extensions: LayerExtension[] = []): boolean {
  return extensions.some(
    extension =>
      (extension.constructor as typeof LayerExtension).extensionName === TerrainExtension.extensionName
  );
}

/**
 * A basemap layer on the terrain: `TerrainExtension` drapes it on the surface, or moves it to the
 * height of the surface, and `TerrainVisibilityExtension` fades its symbols and circles behind the
 * surface. The layer keeps its own extensions, and a `TerrainExtension` among them (from the basemap's
 * `extensions` prop): a second one would do the same work again. On a WebGL 2 device that cannot draw
 * into a float texture, deck.gl has no height map. The symbols and circles there cannot fade.
 */
export function addTerrainExtensions(
  layer: Layer,
  device: Pick<Device, 'type' | 'isTextureFormatRenderable'>
): Layer {
  const hasHeightMap = device.type === 'webgpu' || device.isTextureFormatRenderable('rgba32float');
  const extensions = layer.props.extensions || [];
  return layer.clone({
    extensions: [
      ...extensions,
      TERRAIN_COVER_EXTENSION,
      ...(hasTerrainExtension(extensions) ? [] : [TERRAIN_EXTENSION]),
      ...(hasHeightMap ? [TERRAIN_VISIBILITY_EXTENSION] : [])
    ]
  });
}

/**
 * Draws the layers that lost their `TerrainExtension` as on a flat map. deck.gl keeps the way that a
 * layer draws on a terrain in the state of the layer, and does not tell an extension that a layer
 * loses it. With this state, a layer stays at the height of the last terrain, or does not draw. Each
 * frame looks for it, because a layer can lose its extension later than the map: a tile keeps its
 * sublayers while it is hidden, or while it loads new data.
 */
class LostTerrainEffect implements Effect {
  id = 'basemap-lost-terrain';
  props = null;
  useInPicking = true;
  /** Before deck.gl's `TerrainEffect`, which reads the state. */
  order = -1;

  setup(): void {}

  cleanup(): void {}

  preRender({layers}: PreRenderOptions): void {
    for (const layer of layers) {
      const state = layer.state as {terrainDrawMode?: string} | undefined;
      // A pick that waits for the GPU can have an old instance, with the state of the current one.
      const {extensions} = (layer.getCurrentLayer() ?? layer).props;
      if (state?.terrainDrawMode && !hasTerrainExtension(extensions)) {
        delete state.terrainDrawMode;
        // The effects of the application ran before this one, and can have drawn a shadow.
        layer.setNeedsRedraw();
      }
    }
  }
}

/** The effect of each deck that has a basemap on a terrain. */
export const LOST_TERRAIN_EFFECT: Effect = new LostTerrainEffect();
