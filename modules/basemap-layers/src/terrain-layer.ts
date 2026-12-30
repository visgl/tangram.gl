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
import {isProjectedViewport, lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {isTileInBounds, type SourceTileBounds, WORLD_TILE_EXTENT} from './source-tiles';
import type {BasemapSource, ResolvedBasemapStyle} from './style-resolver';
import {TerrainFogExtension, type TerrainFogExtensionProps} from './terrain-fog-extension';
import {NORTH_POLE_V, SOUTH_POLE_V, TerrainGlobeExtension} from './terrain-globe-extension';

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
 * On a globe, the skirt along the edge of the world goes to the pole (see `TerrainGlobeExtension`).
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
  // The grid, then for each side of the tile one skirt point below each of its edge points.
  const vertexCount = gridCount + 4 * side;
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

  const indices = new Uint32Array(segments * segments * 6 + 4 * segments * 6);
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

  // Deep enough to reach the surface of a neighbor of another zoom, and of a neighbor without data,
  // which is flat at sea level: below sea level and the tile, by a fifth of the tile width, as the
  // skirt of MapLibre GL JS.
  const skirtLength = (EARTH_CIRCUMFERENCE * Math.abs(east - west)) / 360 / 5;
  const skirtBottom = Math.min(minElevation, 0) - skirtLength;
  // The sides in order around the tile: the first grid point of each, and the step to the next one.
  const sides = [
    {start: 0, step: 1, poleV: north > WORLD_EDGE_LATITUDE ? NORTH_POLE_V : undefined},
    {start: segments, step: side},
    {start: gridCount - 1, step: -1, poleV: south < -WORLD_EDGE_LATITUDE ? SOUTH_POLE_V : undefined},
    {start: gridCount - side, step: -side}
  ];
  sides.forEach(({start, step, poleV}, sideIndex) => {
    for (let i = 0; i < side; i++) {
      const gridIndex = start + i * step;
      const index = gridCount + sideIndex * side + i;
      positions[index * 3] = positions[gridIndex * 3];
      positions[index * 3 + 1] = positions[gridIndex * 3 + 1];
      positions[index * 3 + 2] = skirtBottom;
      texCoords[index * 2] = texCoords[gridIndex * 2];
      texCoords[index * 2 + 1] = poleV ?? texCoords[gridIndex * 2 + 1];
      if (i < segments) {
        // The front faces point outward, as those of the grid point up.
        const next = gridIndex + step;
        indices.set([gridIndex, next, index, next, index + 1, index], offset);
        offset += 6;
      }
    }
  });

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
 * A tile of the surface at sea level, and the ids of the views that draw it. It has no layers when the
 * props changed after they were made.
 */
type FlatTile = {mesh: TerrainMesh; layers: Layer[] | null; viewIds: Set<string>};

/**
 * The exaggerated elevation of the displayed surface at a longitude and latitude, from the mesh of
 * the loaded DEM tile of the highest zoom there (`tiles` sorted by zoom, highest first). 0
 * without a tile. A repeated map gives longitudes past 180°.
 */
function getSurfaceElevation(
  tiles: {tile: DemTileHeader; mesh: TerrainMesh}[],
  mapLongitude: number,
  latitude: number
): number {
  const longitude = wrapLongitude(mapLongitude);
  for (const {tile, mesh} of tiles) {
    const bbox = tile.bbox as TileBox;
    const {west, south, east, north} = bbox;
    if (longitude >= west && longitude <= east && latitude >= south && latitude <= north) {
      return getMeshElevation(mesh, (tile.content as DemTile).dim, bbox, longitude, latitude);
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
  if (tiles.some(tile => tile.z <= z && x >> (z - tile.z) === tile.x && y >> (z - tile.z) === tile.y)) {
    return [];
  }
  const inside = tiles.filter(
    tile => tile.z > z && tile.x >> (tile.z - z) === x && tile.y >> (tile.z - z) === y
  );
  if (!inside.length) {
    return [{x, y, z}];
  }
  return [0, 1, 2, 3].flatMap(child =>
    getUncoveredTiles({x: 2 * x + (child % 2), y: 2 * y + (child >> 1), z: z + 1}, inside)
  );
}

/** Whether `bounds` hold the whole Web Mercator world: the tiles in its corners, at any zoom of a view. */
function isWorldBounds(bounds: SourceTileBounds): boolean {
  const z = 24;
  const last = 2 ** z - 1;
  return isTileInBounds({x: 0, y: 0, z}, bounds) && isTileInBounds({x: last, y: last, z}, bounds);
}

/** Shared by all meshes, so that deck.gl does not see their extensions change. */
const SURFACE_EXTENSIONS = [new TerrainFogExtension(), new TerrainGlobeExtension()];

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
 * tiles where a view has no such mesh. Each mesh is a deck.gl terrain layer (see
 * `getSurfaceMeshProps`): it shows the basemap layers that have `TerrainExtension`, and no color of its own.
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
    /** The flat tiles by the `id` of the `tile` of their layers. */
    flatTiles?: Map<string, FlatTile>;
  };

  updateState(params: UpdateParameters<this>): void {
    const {propsOrDataChanged, updateTriggersChanged} = params.changeFlags;
    if (propsOrDataChanged || updateTriggersChanged) {
      // The layers are made again with the new props, as deck.gl does with those of the DEM tiles. The
      // meshes stay: another mesh would make the model of a layer again.
      this.state.flatTiles?.forEach(tile => {
        tile.layers = null;
      });
    }
    super.updateState(params);
  }

  /**
   * The meshes of the DEM tiles, and flat tiles where a view has no such mesh: while DEM tiles load,
   * where they fail or have no data, below the source's `minzoom` and outside its `bounds`.
   * MapLibre GL JS also draws the map flat there. Without a surface, deck.gl would not draw the
   * draped layers at all.
   */
  renderLayers(): Layer | null | LayersList {
    const demLayers = super.renderLayers();
    if (!this.state.tileset || !Array.isArray(demLayers)) {
      return demLayers;
    }
    const layers = ([demLayers, this.renderFlatTiles()] as LayersList).flat(3) as (Layer | null)[];
    // The depth of all meshes comes before their colors (see `renderMesh`).
    const isDepthLayer = (layer: Layer | null) => layer?.props.operation === 'draw';
    return [...layers.filter(isDepthLayer), ...layers.filter(layer => !isDepthLayer(layer))];
  }

  /**
   * The flat tiles of all views. They need no request, so that a view has a surface from its first
   * frame.
   */
  private renderFlatTiles(): Layer[] {
    const {layerManager, viewport: currentViewport} = this.context;
    const previousTiles = this.state.flatTiles;
    const flatTiles = new Map<string, FlatTile>();
    for (const viewport of layerManager?.getViewports() ?? [currentViewport]) {
      for (const index of this.getFlatTileIndexes(viewport)) {
        const id = `flat-${index.z}-${index.x}-${index.y}`;
        let flatTile = flatTiles.get(id);
        if (!flatTile) {
          flatTile = {...this.renderFlatTile(id, index, viewport, previousTiles?.get(id)), viewIds: new Set()};
          flatTiles.set(id, flatTile);
        }
        flatTile.viewIds.add(viewport.id || 'default');
      }
    }
    this.state.flatTiles = flatTiles;
    return [...flatTiles.values()].flatMap(({layers}) => layers!);
  }

  private renderFlatTile(
    id: string,
    index: TileIndex,
    viewport: Viewport,
    previous?: FlatTile
  ): Omit<FlatTile, 'viewIds'> {
    if (previous?.layers) {
      return previous;
    }
    const {tileSize} = this.props;
    const bbox = demAdapter.getTileBoundingBox({viewState: viewport, tileSize}, index) as TileBox;
    const {west, south, east, north} = bbox;
    // As the tiles of a tileset: deck.gl draws the draped layers for the whole box of a tile.
    const tile = {id, index, bbox, boundingBox: [[west, south], [east, north]]};
    const mesh = previous?.mesh ?? createFlatMesh(index.z, bbox);
    return {mesh, layers: this.renderMesh({...this.getSubLayerProps({id}), _offset: 0, tile}, mesh)};
  }

  /** The tiles that cover a view, without the parts where the meshes of DEM tiles show. */
  private getFlatTileIndexes(viewport: Viewport): TileIndex[] {
    const {tileLayers, tilesetViews} = this.state;
    const view = tilesetViews.get(viewport.id || 'default');
    if (!view) {
      return [];
    }
    const {sourceBounds, tileSize, maxZoom} = this.props;
    const hasMesh = (tile: DemTileHeader) => Boolean(tileLayers.get(tile.id)?.length);
    const isCovered = Boolean(view.selectedTiles?.length && view.selectedTiles.every(hasMesh));
    if (isCovered && (!sourceBounds || isWorldBounds(sourceBounds))) {
      return [];
    }
    const meshIndexes = view.visibleTiles.filter(hasMesh).map(tile => tile.index);
    // A world extent keeps the zoom-0 tiles when the view zooms out below zoom 0, for example a
    // whole globe. Without it, no tile is selected there and the draped basemap has no surface.
    const options = {tileSize, minZoom: 0, maxZoom: maxZoom ?? undefined, extent: WORLD_TILE_EXTENT};
    return demAdapter
      .getTileIndices({viewState: viewport, ...options})
      .flatMap(index => getUncoveredTiles(index, meshIndexes));
  }

  filterSubLayer(context: FilterContext): boolean {
    const {layer, viewport, cullRect} = context;
    const {tile, mesh} = layer.props as unknown as {tile: {id: string}; mesh: TerrainMesh};
    const flatTile = this.state.flatTiles?.get(tile.id);
    // deck.gl culls a tile by its box at elevation 0. A raised mesh shows above that box on a
    // pitched view, and a pick there would miss the draped layers. The mesh's own elevations
    // are used, as deck.gl's `TerrainLayer` does with `zRange`.
    const pickRect = isProjectedViewport(viewport) ? undefined : cullRect;
    const isInView = flatTile
      ? flatTile.viewIds.has(viewport.id || 'default')
      : super.filterSubLayer(pickRect ? {...context, cullRect: undefined} : context);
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
    // The meshes that show: the ray meets them, not the DEM pixels. One lookup of the loaded tiles
    // serves all of them: a pick reads the tileset a fixed number of times, not once per tile.
    const loaded = this.getLoadedDemTiles();
    // Only the meshes that the picked view draws: a cached tile of another zoom has other heights.
    const view = this.state.tilesetViews?.get(viewport.id || 'default');
    const tiles = (this.state.tileset?.tiles || [])
      .filter(tile => tile.contentReady && tile.content && (!view || view.isTileVisible(tile)))
      .sort((a, b) => b.index.z - a.index.z)
      .map(tile => ({tile, mesh: this.getTileMesh(tile, tile.content as DemTile, loaded)}));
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
