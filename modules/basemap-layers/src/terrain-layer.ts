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
  Viewport
} from '@deck.gl/core';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {_Tile2DLayer as Tile2DLayer} from '@deck.gl/geo-layers';
import {SimpleMeshLayer} from '@deck.gl/mesh-layers';
import {
  DemTileLayer,
  getBorderedElevations,
  type DemNeighbors,
  type DemTile,
  type DemTileHeader,
  type DemTileLayerProps
} from './hillshade-layer';
import {demAdapter} from './projected-tileset';
import {isTerrainTileInCullRect} from './terrain-culling';
import {isProjectedViewport, lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {type SourceTileBounds, WORLD_TILE_EXTENT} from './source-tiles';
import type {BasemapSource, ResolvedBasemapStyle} from './style-resolver';

/**
 * The style's root `terrain`, drawn as MapLibre GL JS draws it: the basemap on a 3D surface made
 * from the elevations of a `raster-dem` source, multiplied by `exaggeration`.
 *
 * The surface is a deck.gl `SimpleMeshLayer` per DEM tile, with `operation: 'terrain'`. deck.gl's
 * `TerrainExtension` draws the other basemap layers into a texture of each tile (fills, lines,
 * rasters, hillshades) or moves them to the height of the surface (labels, circles, extrusions).
 * The surface takes its color only from that texture, as MapLibre's terrain has no color itself.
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
 * The exaggerated elevation of the mesh of a DEM tile (see `createTerrainMesh`) at a longitude and
 * latitude in the tile: the height of the triangle that shows there, interpolated as the GPU
 * interpolates it, linearly in Web Mercator.
 */
function getMeshElevation(
  mesh: TerrainMesh,
  dim: number,
  {west, south, east, north}: TileBox,
  longitude: number,
  latitude: number
): number {
  const {stride, segments} = getMeshGrid(dim);
  const side = segments + 1;
  const northY = latitudeToMercatorY(north);
  const v = (northY - latitudeToMercatorY(latitude)) / (northY - latitudeToMercatorY(south));
  const u = (longitude - west) / (east - west);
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
 * The positions are relative to `origin`, a longitude and latitude (see `TerrainMesh`).
 */
export function createTerrainMesh(
  dem: DemTile,
  {west, south, east, north}: TileBox,
  exaggeration: number,
  getNeighbor: DemNeighbors = () => null,
  origin: readonly [number, number] = [0, 0]
): TerrainMesh {
  const [originLongitude, originLatitude] = origin;
  const {dim} = dem;
  const getElevation = getBorderedElevations(dem, getNeighbor);
  const {stride, segments} = getMeshGrid(dim);
  const side = segments + 1;
  const gridCount = side * side;
  // The grid, then one skirt point below each of the 4 * segments edge points.
  const vertexCount = gridCount + 4 * segments;
  const positions = new Float32Array(vertexCount * 3);
  const texCoords = new Float32Array(vertexCount * 2);
  const northY = latitudeToMercatorY(north);
  const southY = latitudeToMercatorY(south);

  let minElevation = Infinity;
  let maxElevation = -Infinity;
  for (let row = 0; row < side; row++) {
    const pixelY = Math.min(row * stride, dim);
    const v = pixelY / dim;
    const latitude = mercatorYToLatitude(northY + (southY - northY) * v) - originLatitude;
    for (let column = 0; column < side; column++) {
      const pixelX = Math.min(column * stride, dim);
      const u = pixelX / dim;
      const elevation =
        ((getElevation(pixelX - 1, pixelY - 1) +
          getElevation(pixelX, pixelY - 1) +
          getElevation(pixelX - 1, pixelY) +
          getElevation(pixelX, pixelY)) /
          4) *
        exaggeration;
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

  // The edge points, in order around the tile.
  const edge: number[] = [];
  for (let i = 0; i < segments; i++) edge.push(i);
  for (let i = 0; i < segments; i++) edge.push(segments + i * side);
  for (let i = 0; i < segments; i++) edge.push(gridCount - 1 - i);
  for (let i = 0; i < segments; i++) edge.push((segments - i) * side);
  // Deep enough to reach the surface of a neighbor of another zoom, and of a neighbor without data,
  // which is flat at sea level: below sea level and the tile, by a fifth of the tile width, as the
  // skirt of MapLibre GL JS.
  const skirtLength = (EARTH_CIRCUMFERENCE * Math.abs(east - west)) / 360 / 5;
  const skirtBottom = Math.min(minElevation, 0) - skirtLength;
  edge.forEach((gridIndex, i) => {
    const index = gridCount + i;
    positions[index * 3] = positions[gridIndex * 3];
    positions[index * 3 + 1] = positions[gridIndex * 3 + 1];
    positions[index * 3 + 2] = skirtBottom;
    texCoords[index * 2] = texCoords[gridIndex * 2];
    texCoords[index * 2 + 1] = texCoords[gridIndex * 2 + 1];
  });

  const indices = new Uint32Array(segments * segments * 6 + edge.length * 6);
  let offset = 0;
  for (let row = 0; row < segments; row++) {
    for (let column = 0; column < segments; column++) {
      const a = row * side + column;
      const b = a + 1;
      const c = a + side;
      const d = c + 1;
      indices.set([a, c, b, b, c, d], offset);
      offset += 6;
    }
  }
  for (let i = 0; i < edge.length; i++) {
    const a = edge[i];
    const b = edge[(i + 1) % edge.length];
    const skirtA = gridCount + i;
    const skirtB = gridCount + ((i + 1) % edge.length);
    indices.set([a, skirtA, b, b, skirtA, skirtB], offset);
    offset += 6;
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
        [west - originLongitude, south - originLatitude, skirtBottom],
        [east - originLongitude, north - originLatitude, maxElevation]
      ]
    },
    origin: [originLongitude, originLatitude, 0]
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
};

const SINGLE_INSTANCE = [0];

/** The DEM of a tile without data: one pixel at sea level. */
const FLAT_DEM: DemTile = {dim: 1, elevations: new Float32Array(1)};

/** The squares on a side of a tile of the flat surface: enough to follow the curve of a globe. */
const FLAT_SURFACE_SEGMENTS = 16;
const FLAT_SURFACE_DEM: DemTile = {
  dim: FLAT_SURFACE_SEGMENTS,
  elevations: new Float32Array(FLAT_SURFACE_SEGMENTS ** 2)
};

/** The mesh of a tile of the flat surface: a grid at sea level, without a skirt. */
function createFlatSurfaceMesh(zoom: number, bbox: TileBox): TerrainMesh {
  const mesh = createTerrainMesh(FLAT_SURFACE_DEM, bbox, 0, undefined, getMeshOrigin(zoom, bbox));
  const gridIndexCount = FLAT_SURFACE_SEGMENTS ** 2 * 6;
  return {...mesh, indices: {value: mesh.indices.value.subarray(0, gridIndexCount), size: 1}};
}

const elevationRanges = new WeakMap<DemTile, {min: number; max: number}>();

/** The lowest and highest elevations of a DEM tile. */
function getElevationRange(dem: DemTile): {min: number; max: number} {
  let range = elevationRanges.get(dem);
  if (!range) {
    range = {min: Infinity, max: -Infinity};
    for (const elevation of dem.elevations) {
      range.min = Math.min(range.min, elevation);
      range.max = Math.max(range.max, elevation);
    }
    elevationRanges.set(dem, range);
  }
  return range;
}

/**
 * The exaggerated elevation of the displayed surface at a longitude and latitude, from the mesh of
 * the loaded DEM tile of the highest zoom there (`tiles` sorted by zoom, highest first). 0
 * without a tile.
 */
function getSurfaceElevation(
  tiles: {tile: DemTileHeader; mesh: TerrainMesh}[],
  longitude: number,
  latitude: number
): number {
  for (const {tile, mesh} of tiles) {
    const bbox = tile.bbox as TileBox;
    const {west, south, east, north} = bbox;
    if (longitude >= west && longitude <= east && latitude >= south && latitude <= north) {
      return getMeshElevation(mesh, (tile.content as DemTile).dim, bbox, longitude, latitude);
    }
  }
  return 0;
}

/** Whether `bounds` hold the whole Web Mercator world. */
function isWorldBounds([west, south, east, north]: SourceTileBounds): boolean {
  return west <= -180 && east >= 180 && south <= -85.0511 && north >= 85.0511;
}

/** The props of a mesh of the surface, which shows the draped layers and no color of its own. */
function getSurfaceMeshProps(mesh: TerrainMesh) {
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
    getColor: [0, 0, 0, 0],
    // Not lit: the draped layers carry their own shading, as in MapLibre.
    material: {unlit: true},
    operation: 'terrain',
    // The surface has no features of its own: the draped layers are picked. deck.gl draws a
    // pickable terrain layer into its picking cover, but gives a layer index only to a layer
    // that also draws (`terrain+draw`). The surface would write the alpha of no layer there.
    pickable: false
  } as const;
}

/**
 * The terrain surface of a style: one mesh per tile of its `raster-dem` source, whose decoded tiles
 * it shares with the source's `hillshade` and `color-relief` layers (see `DemTileLayer`). Each
 * mesh is a deck.gl terrain layer (`operation: 'terrain'`): it shows the basemap layers that have
 * `TerrainExtension`, and no color of its own.
 */
export class TerrainTileLayer extends DemTileLayer<TerrainTileLayerProps> {
  static layerName = 'TerrainTileLayer';
  static defaultProps = {
    ...DemTileLayer.defaultProps,
    exaggeration: {type: 'number', value: 1},
    sourceBounds: {type: 'array', value: null, optional: true, compare: true}
  };

  /**
   * The DEM tiles, and under them a flat surface where they do not cover the view: before they
   * load, below the source's `minzoom` and outside its `bounds`. MapLibre GL JS also draws the
   * map flat there. Without a surface, deck.gl would not draw the draped layers at all.
   */
  renderLayers(): Layer | null | LayersList {
    const layers = super.renderLayers();
    return this.shouldRenderFlatSurface() ? [this.renderFlatSurface(), layers] : layers;
  }

  filterSubLayer(context: FilterContext): boolean {
    // The flat surface selects its own tiles.
    const {layer, viewport, cullRect} = context;
    if (layer.id === this.getFlatSurfaceId()) {
      return true;
    }
    // deck.gl culls a tile by its box at elevation 0. A raised mesh shows above that box on a
    // pitched view, and a pick there would miss the draped layers. The mesh's own elevations
    // are used, as deck.gl's `TerrainLayer` does with `zRange`.
    const mesh = (layer.props as {mesh?: TerrainMesh}).mesh;
    if (cullRect && mesh && !isProjectedViewport(viewport)) {
      const {origin, header} = mesh;
      const boundingBox = header.boundingBox.map(corner => corner.map((value, axis) => value + origin[axis]));
      return (
        super.filterSubLayer({...context, cullRect: undefined}) &&
        isTerrainTileInCullRect(viewport, cullRect, boundingBox as [number[], number[]])
      );
    }
    return super.filterSubLayer(context);
  }

  private getFlatSurfaceId(): string {
    return `${this.props.id}-flat`;
  }

  private shouldRenderFlatSurface(): boolean {
    const view = this.state.tilesetViews?.get(this.context.viewport?.id || 'default');
    const {sourceBounds} = this.props;
    return (
      !this.isLoaded ||
      !view?.selectedTiles?.length ||
      // All views share this layer. Any failed selection needs a surface under it.
      Array.from(this.state.tilesetViews.values()).some(
        current => current.selectedTiles?.some(tile => tile.contentState === 'failed')
      ) ||
      Boolean(sourceBounds && !isWorldBounds(sourceBounds))
    );
  }

  /**
   * One flat mesh per tile of the view, drawn first and without depth: the DEM tiles draw over it,
   * also where they are below sea level.
   */
  private renderFlatSurface(): Layer {
    return new FlatSurfaceTileLayer({
      id: this.getFlatSurfaceId(),
      tileSize: this.props.tileSize,
      maxZoom: this.props.maxZoom,
      // A world extent keeps the zoom-0 tiles when the view zooms out below zoom 0, for example a
      // whole globe. Without it, no tile is selected there and the draped basemap has no surface.
      minZoom: 0,
      extent: WORLD_TILE_EXTENT
    });
  }

  /**
   * The point of the surface at a pixel of `viewport` (relative to the viewport): longitude,
   * latitude and exaggerated elevation, or null when the pixel shows no ground. deck.gl unprojects a
   * picked pixel at elevation 0, which is not where a draped feature shows on raised terrain.
   */
  unprojectOnSurface(viewport: Viewport, [x, y]: readonly number[]): number[] | null {
    const {exaggeration} = this.props;
    // The meshes that show: the ray meets them, not the DEM pixels. One lookup of the loaded tiles
    // serves all of them: a pick reads the tileset a fixed number of times, not once per tile.
    const loaded = this.getLoadedDemTiles();
    // Only the meshes that the picked view draws: a cached tile of another zoom has other heights.
    const view = this.state.tilesetViews?.get(viewport.id || 'default');
    const tiles = (this.state.tileset?.tiles || [])
      .filter(tile => tile.contentReady && tile.content && (!view || view.isTileVisible(tile)))
      .sort((a, b) => b.index.z - a.index.z)
      .map(tile => ({tile, mesh: this.getTileMesh(tile, tile.content as DemTile, loaded)}));
    let top = 1;
    let bottom = -1;
    for (const {tile} of tiles) {
      const {min, max} = getElevationRange(tile.content as DemTile);
      top = Math.max(top, max * exaggeration + 1);
      bottom = Math.min(bottom, min * exaggeration - 1);
    }
    const pointAt = (z: number): number[] | null => {
      const point = viewport.unproject([x, y], {targetZ: z});
      return point.every(Number.isFinite) ? point : null;
    };
    // Above the surface: the ray height minus the surface height under it.
    const heightAbove = (z: number): number | null => {
      const point = pointAt(z);
      return point && z - getSurfaceElevation(tiles, point[0], point[1]);
    };
    let steps = 128;
    const finestTile = tiles[0]?.tile;
    if (finestTile && (!('pitch' in viewport) || viewport.pitch !== 0)) {
      const topPoint = pointAt(top);
      const bottomPoint = pointAt(bottom);
      if (topPoint && bottomPoint) {
        // The mesh grid is in Web Mercator. Step by at most about a cell of the finest tile
        // so a pitched ray can meet a narrow ridge. Cap the work for rays near the horizon.
        const [topX, topY] = lngLatToMercatorWorld(topPoint);
        const [bottomX, bottomY] = lngLatToMercatorWorld(bottomPoint);
        const distance = Math.hypot(bottomX - topX, bottomY - topY);
        const cellSize = MERCATOR_WORLD_SIZE / (2 ** finestTile.index.z * MAX_MESH_SEGMENTS);
        steps = Math.min(4096, Math.max(steps, Math.ceil(distance / cellSize)));
      }
    }
    // Walk down the ray from above the highest point to the first point under the surface, then
    // halve the step between them.
    let high = top;
    for (let step = 1; step <= steps; step++) {
      let low = top + ((bottom - top) * step) / steps;
      const above = heightAbove(low);
      if (above === null) {
        return null;
      }
      if (above <= 0) {
        for (let i = 0; i < 24; i++) {
          const middle = (high + low) / 2;
          if ((heightAbove(middle) ?? 0) > 0) high = middle;
          else low = middle;
        }
        return pointAt((high + low) / 2);
      }
      high = low;
    }
    return null;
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

  renderSubLayers(props: any): Layer | null | LayersList {
    const dem = props.data as DemTile | null;
    const tile = props.tile as DemTileHeader;
    const bbox = tile.bbox as TileBox;
    // The flat surface covers failures. A successful empty tile gets its own sea-level mesh.
    if (tile.contentState === 'failed') return null;
    const mesh = dem
      ? this.getTileMesh(tile, dem)
      : createTerrainMesh(FLAT_DEM, bbox, 0, undefined, getMeshOrigin(tile.index.z, bbox));
    return new SimpleMeshLayer({
      ...props,
      ...getSurfaceMeshProps(mesh),
      parameters: {depthWriteEnabled: true, depthCompare: 'less-equal', cullMode: 'none'}
    } as any);
  }
}

/** The tiles of the flat surface, selected as the tiles of the DEM source. */
class FlatSurfaceTileLayer extends Tile2DLayer<null> {
  static layerName = 'FlatSurfaceTileLayer';
  static defaultProps = {
    ...Tile2DLayer.defaultProps,
    adapter: {type: 'object', value: demAdapter},
    // The tiles need no data.
    getTileData: {type: 'function', value: () => null}
  };

  renderSubLayers(props: any): Layer {
    return new SimpleMeshLayer({
      ...props,
      ...getSurfaceMeshProps(createFlatSurfaceMesh(props.tile.index.z, props.tile.bbox as TileBox)),
      // Only the faces toward the camera: the far side of a globe does not show through.
      parameters: {depthWriteEnabled: false, depthCompare: 'less-equal', cullMode: 'back'}
    } as any);
  }
}

/** One extension for every draped layer, so that deck.gl does not see their extensions change. */
const TERRAIN_EXTENSION = new TerrainExtension();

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
 * height of the surface. The layer keeps its own extensions, and a `TerrainExtension` among them
 * (from the basemap's `extensions` prop): a second one would do the same work again.
 */
export function addTerrainExtension(layer: Layer): Layer {
  const extensions = layer.props.extensions || [];
  return hasTerrainExtension(extensions)
    ? layer
    : layer.clone({extensions: [...extensions, TERRAIN_EXTENSION]});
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
