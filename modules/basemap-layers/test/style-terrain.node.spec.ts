// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, describe, expect, test, vi} from 'vitest';
import {
  WebMercatorViewport,
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {Tile2D, Tileset2D, type TileIndex} from '@loaders.gl/tiles/tileset-2d';
import {_TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
import {BasemapSkyLayer} from '../src/atmosphere-layer';
import {BasemapLayer} from '../src/basemap-layer';
import type {DemTile} from '../src/hillshade-layer';
import {createTerrainMesh, getStyleTerrain, TerrainTileLayer} from '../src/terrain-layer';

const DEM_SOURCE = {
  type: 'raster-dem',
  tiles: ['https://dem.test/{z}/{x}/{y}.png'],
  encoding: 'terrarium',
  tileSize: 256
};

function getStyle(terrain: unknown): any {
  return {
    version: 8,
    sources: {
      dem: DEM_SOURCE,
      streets: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.pbf']}
    },
    terrain,
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water'}
    ]
  };
}

function demOf(dim: number, getElevation: (x: number, y: number) => number): DemTile {
  const elevations = new Float32Array(dim * dim);
  for (let y = 0; y < dim; y++) {
    for (let x = 0; x < dim; x++) {
      elevations[y * dim + x] = getElevation(x, y);
    }
  }
  return {dim, elevations};
}

describe('getStyleTerrain', () => {
  test('reads the source and the exaggeration', () => {
    const style = getStyle({source: 'dem', exaggeration: 2.5});
    expect(getStyleTerrain(style)).toEqual({
      sourceId: 'dem',
      source: style.sources.dem,
      exaggeration: 2.5
    });
  });

  test('the exaggeration is 1 by default, and for a value out of range', () => {
    expect(getStyleTerrain(getStyle({source: 'dem'}))?.exaggeration).toBe(1);
    expect(getStyleTerrain(getStyle({source: 'dem', exaggeration: -1}))?.exaggeration).toBe(1);
    expect(getStyleTerrain(getStyle({source: 'dem', exaggeration: '2'}))?.exaggeration).toBe(1);
    expect(getStyleTerrain(getStyle({source: 'dem', exaggeration: 0}))?.exaggeration).toBe(0);
  });

  test('no terrain without a raster-dem source', () => {
    expect(getStyleTerrain(null)).toBeNull();
    expect(getStyleTerrain(getStyle(undefined))).toBeNull();
    expect(getStyleTerrain(getStyle({}))).toBeNull();
    expect(getStyleTerrain(getStyle({source: 'missing'}))).toBeNull();
    expect(getStyleTerrain(getStyle({source: 'streets'}))).toBeNull();
  });
});

describe('createTerrainMesh', () => {
  const box = {west: 0, south: 0, east: 90, north: 66.51326044311186};

  test('a grid at the corners of the DEM pixels, with exaggerated mean elevations', () => {
    const dem = demOf(4, x => x * 100);
    const mesh = createTerrainMesh(dem, box, 2);
    const positions = mesh.attributes.POSITION.value;
    // 5 x 5 grid points and a skirt point below each of the 16 edge points.
    expect(mesh.header.vertexCount).toBe(25 + 16);
    expect(positions.length).toBe(41 * 3);
    // Grid point (2, 2) is between pixels 1 and 2 of each row: mean 150 m, exaggerated 300 m.
    const center = 2 * 5 + 2;
    expect(positions[center * 3]).toBeCloseTo(45);
    expect(positions[center * 3 + 2]).toBeCloseTo(300);
    // The corners and the edges take the nearest edge pixel where no neighbor is loaded.
    expect(positions[2]).toBeCloseTo(0);
    expect(positions[4 * 3 + 2]).toBeCloseTo(600);
    // Rows are spaced evenly in Web Mercator: the middle row of this tile is at latitude 40.98°.
    expect(positions[center * 3 + 1]).toBeCloseTo(40.97989806962013, 4);
    expect(positions[1]).toBeCloseTo(box.north, 5);
    expect(positions[(4 * 5) * 3 + 1]).toBeCloseTo(0, 5);
    // 4 x 4 squares and 16 skirt squares, two triangles each.
    expect(mesh.indices.value.length).toBe((16 + 16) * 6);
    expect(Math.max(...mesh.indices.value)).toBe(40);
    expect(mesh.header.boundingBox[1]).toEqual([90, box.north, 600]);
  });

  test('the skirt hangs below the edge by more than the range of elevations', () => {
    const mesh = createTerrainMesh(demOf(4, x => x * 100), box, 1);
    const positions = mesh.attributes.POSITION.value;
    // The first skirt point is below the north-west corner.
    expect(positions[25 * 3]).toBe(positions[0]);
    expect(positions[25 * 3 + 2]).toBeLessThan(positions[2] - 300);
  });

  test('the skirt reaches a flat neighbor at sea level, and lower neighbors', () => {
    // A plateau tile of zoom 11, beside tiles without data, which are flat at 0 m.
    const size = 360 / 2 ** 11;
    const zoom11 = {west: 0, south: 0, east: size, north: size};
    const plateau = createTerrainMesh(demOf(4, () => 2000), zoom11, 1).attributes.POSITION.value;
    const flat = createTerrainMesh(demOf(1, () => 0), zoom11, 0).attributes.POSITION.value;
    // As MapLibre GL JS: a skirt of at least a fifth of the tile width, below sea level.
    const skirtLength = (2 * Math.PI * 6378137) / 2 ** 11 / 5;
    for (let index = 25; index < 41; index++) {
      expect(plateau[index * 3 + 2]).toBeLessThanOrEqual(-skirtLength);
    }
    for (let index = 4; index < 8; index++) {
      expect(flat[index * 3 + 2]).toBeLessThanOrEqual(-skirtLength);
    }
  });

  test('adjacent tiles share their edge elevations', () => {
    const west = demOf(4, x => x * 10);
    const east = demOf(4, x => 1000 + x * 10);
    const westMesh = createTerrainMesh(west, box, 1, dx => (dx === 1 ? east : null));
    const eastMesh = createTerrainMesh(
      east,
      {...box, west: 90, east: 180},
      1,
      dx => (dx === -1 ? west : null)
    );
    for (let row = 0; row < 5; row++) {
      const westEdge = westMesh.attributes.POSITION.value[(row * 5 + 4) * 3 + 2];
      const eastEdge = eastMesh.attributes.POSITION.value[row * 5 * 3 + 2];
      expect(westEdge).toBe(eastEdge);
    }
  });

  test('a large tile has at most 128 squares on a side', () => {
    const mesh = createTerrainMesh(demOf(512, () => 0), box, 1);
    expect(mesh.header.vertexCount).toBe(129 * 129 + 4 * 128);
  });

  test('positions relative to an origin keep the detail of a small tile', () => {
    // A zoom-22 tile near longitude 120°, about 0.000086° wide. Absolute longitudes in 32-bit
    // floats are 0.0000076° apart there: the 129 columns would fall on about 12 values.
    const tile = demTileAt(3_495_253, 1_677_721, 22, demOf(256, () => 0));
    const {west, east, north, south} = tile.bbox;
    const origin = [(west + east) / 2, (north + south) / 2] as const;
    const mesh = createTerrainMesh(tile.content, tile.bbox, 1, undefined, origin);
    const positions = mesh.attributes.POSITION.value;
    const longitudes = new Set<number>();
    for (let column = 0; column < 129; column++) {
      const longitude = origin[0] + positions[column * 3];
      longitudes.add(longitude);
      expect(Math.abs(longitude - (west + ((east - west) * column) / 128))).toBeLessThan(1e-10);
    }
    expect(longitudes.size).toBe(129);
    for (let row = 0; row < 128; row++) {
      expect(origin[1] + positions[row * 129 * 3 + 1]).not.toBe(origin[1] + positions[(row + 1) * 129 * 3 + 1]);
    }
    expect(Math.abs(origin[1] + positions[1] - north)).toBeLessThan(1e-10);
  });

  test('exaggeration 0 is flat', () => {
    const mesh = createTerrainMesh(demOf(4, x => x * 100), box, 0);
    const positions = mesh.attributes.POSITION.value;
    for (let index = 0; index < 25; index++) {
      expect(positions[index * 3 + 2]).toBe(0);
    }
  });
});

/** The header of a loaded DEM tile at `x`, `y`, `z`, with its box in degrees. */
function demTileAt(x: number, y: number, z: number, content: DemTile) {
  const count = 2 ** z;
  const latitudeAt = (row: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / count))) * 180) / Math.PI;
  return {
    id: `${x}-${y}-${z}`,
    index: {x, y, z},
    bbox: {west: (x / count) * 360 - 180, east: ((x + 1) / count) * 360 - 180, north: latitudeAt(y), south: latitudeAt(y + 1)},
    content,
    contentReady: true
  };
}

/** A terrain layer whose tileset holds `tiles`, as after they load. */
function terrainLayerWith(tiles: unknown[], exaggeration = 1): TerrainTileLayer {
  const layer = new TerrainTileLayer({id: 'terrain', exaggeration} as any);
  (layer as any).state = {tileset: {tiles}};
  return layer;
}

describe('TerrainTileLayer meshes', () => {
  /** The mesh layer of one tile. */
  function renderTile(tile: ReturnType<typeof demTileAt>): any {
    const layer = terrainLayerWith([tile]);
    return layer.renderSubLayers({id: 'tile', data: tile.content, tile});
  }

  test('a tile from zoom 10 is drawn relative to its center', () => {
    const tile = demTileAt(3_413, 1_638, 12, demOf(4, () => 100));
    const {west, east, north, south} = tile.bbox;
    const {props} = renderTile(tile);
    expect(props.coordinateSystem).toBe('lnglat-offsets');
    expect(props.coordinateOrigin).toEqual([(west + east) / 2, (north + south) / 2, 0]);
    const positions = props.mesh.attributes.POSITION.value;
    expect(positions[0]).toBeCloseTo((west - east) / 2, 8);
    expect(positions[1]).toBeCloseTo((north - south) / 2, 8);
    expect(props.mesh.header.boundingBox[1][0]).toBeCloseTo((east - west) / 2, 12);
  });

  test('a tile below zoom 10 is drawn with absolute positions', () => {
    const tile = demTileAt(26, 12, 6, demOf(4, () => 100));
    const {props} = renderTile(tile);
    expect(props.coordinateSystem).toBe('lnglat');
    expect(props.coordinateOrigin).toEqual([0, 0, 0]);
    expect(props.mesh.attributes.POSITION.value[0]).toBeCloseTo(tile.bbox.west, 5);
  });
});

describe('TerrainTileLayer.unprojectOnSurface', () => {
  test('meets the displayed mesh, not the DEM pixels', () => {
    // Pixel columns of 0 m and 1000 m. Each inner mesh point is the mean of two columns: the
    // displayed surface is flat at 500 m, between the edges of the tile.
    const tile = demTileAt(300, 400, 10, demOf(8, x => (x % 2) * 1000));
    const {west, east, north, south} = tile.bbox;
    const viewport = new WebMercatorViewport({
      width: 256,
      height: 256,
      longitude: (west + east) / 2,
      latitude: (north + south) / 2,
      zoom: 10
    });
    const layer = terrainLayerWith([tile], 2);
    for (let x = 16; x < 256; x += 16) {
      const point = layer.unprojectOnSurface(viewport, [x, 128]);
      expect(point).not.toBeNull();
      expect(point![2]).toBeCloseTo(1000, 3);
    }
    // On a pitched view, the longitude and latitude are where the ray meets the mesh.
    const pitched = new WebMercatorViewport({...viewport, pitch: 60});
    for (const pixel of [
      [128, 128],
      [64, 160],
      [200, 200]
    ]) {
      const point = layer.unprojectOnSurface(pitched, pixel)!;
      const expected = pitched.unproject(pixel, {targetZ: 1000});
      expect(point[0]).toBeCloseTo(expected[0], 7);
      expect(point[1]).toBeCloseTo(expected[1], 7);
      expect(point[2]).toBeCloseTo(1000, 3);
    }
  });

  test('follows the triangles of the mesh between its points', () => {
    // A slope that rises 100 m per DEM pixel to the east, and 10 m per pixel to the south.
    const tile = demTileAt(300, 400, 10, demOf(8, (x, y) => x * 100 + y * 10));
    const {west, east, north, south} = tile.bbox;
    const viewport = new WebMercatorViewport({
      width: 512,
      height: 512,
      longitude: (west + east) / 2,
      latitude: (north + south) / 2,
      zoom: 10
    });
    const layer = terrainLayerWith([tile]);
    // An inner mesh point at DEM pixel corner (i, j) is at 100 * (i - 0.5) + 10 * (j - 0.5) m, and
    // the mesh is a plane there, linear in longitude and in Web Mercator y.
    const mercatorY = (latitude: number) => Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360));
    for (const pixel of [
      [130, 140],
      [200, 300],
      [333, 222],
      [380, 380]
    ]) {
      const [longitude, latitude, elevation] = layer.unprojectOnSurface(viewport, pixel)!;
      const i = ((longitude - west) / (east - west)) * 8;
      const j = ((mercatorY(north) - mercatorY(latitude)) / (mercatorY(north) - mercatorY(south))) * 8;
      expect(i).toBeGreaterThan(1);
      expect(i).toBeLessThan(7);
      expect(j).toBeGreaterThan(1);
      expect(j).toBeLessThan(7);
      expect(elevation).toBeCloseTo(100 * (i - 0.5) + 10 * (j - 0.5), 3);
    }
  });

  test('meets a narrow ridge before the lower ground behind it', () => {
    // The two high DEM columns make one high mesh column (64), with a slope on each side.
    const tile = demTileAt(2 ** 17, 2 ** 17, 18, demOf(256, x => (x === 127 || x === 128 ? 200 : 5)));
    const {west, east, north, south} = tile.bbox;
    const cellWidth = (east - west) / 128;
    // The ray looks east, through the two-cell ridge between samples of the 128-step walk.
    const viewport = new WebMercatorViewport({
      width: 512,
      height: 512,
      longitude: west + 100.5 * cellWidth,
      latitude: (north + south) / 2,
      zoom: 16,
      pitch: 60,
      bearing: 90
    });
    const layer = terrainLayerWith([tile]);
    const [longitude, , elevation] = layer.unprojectOnSurface(viewport, [256, 256])!;
    expect(elevation).toBeGreaterThan(25);
    expect(longitude).toBeGreaterThan(west + 63 * cellWidth);
    expect(longitude).toBeLessThan(west + 64 * cellWidth);
  });

  test('meets only the meshes that the picked view draws', () => {
    // A coarse tile at 300 m that the view draws, and a cached finer tile at 1000 m inside it that
    // the view no longer draws, as after a zoom out.
    const coarse = demTileAt(300, 400, 10, demOf(8, () => 300));
    const fine = demTileAt(600, 800, 11, demOf(8, () => 1000));
    const {west, east, north, south} = fine.bbox;
    const viewport = new WebMercatorViewport({
      id: 'main',
      width: 256,
      height: 256,
      longitude: (west + east) / 2,
      latitude: (north + south) / 2,
      zoom: 10
    });
    const layer = terrainLayerWith([coarse, fine]);
    (layer as any).state.tilesetViews = new Map([
      ['main', {isTileVisible: (tile: {id: string}) => tile.id === coarse.id}]
    ]);
    const point = layer.unprojectOnSurface(viewport, [128, 128])!;
    expect(point[2]).toBeCloseTo(300, 3);
  });

  test('reads the tileset once for all tiles, and meshes them as they are drawn', () => {
    // A 4 x 4 block of loaded tiles at 300 m.
    const tiles: ReturnType<typeof demTileAt>[] = [];
    for (let y = 398; y < 402; y++) {
      for (let x = 298; x < 302; x++) {
        tiles.push(demTileAt(x, y, 10, demOf(8, () => 300)));
      }
    }
    const layer = terrainLayerWith([]);
    let tilesetReads = 0;
    (layer as any).state = {
      tileset: {
        get tiles() {
          tilesetReads++;
          return tiles;
        }
      }
    };
    const meshes = new Map<string, unknown>();
    const getTileMesh = (layer as any).getTileMesh.bind(layer);
    (layer as any).getTileMesh = (tile: {id: string}, ...rest: unknown[]) => {
      const mesh = getTileMesh(tile, ...rest);
      meshes.set(tile.id, mesh);
      return mesh;
    };
    const {west, north} = tiles[5].bbox;
    const viewport = new WebMercatorViewport({width: 256, height: 256, longitude: west, latitude: north, zoom: 10, pitch: 45});
    const point = layer.unprojectOnSurface(viewport, [128, 128])!;
    const expected = viewport.unproject([128, 128], {targetZ: 300});
    expect(point[0]).toBeCloseTo(expected[0], 7);
    expect(point[1]).toBeCloseTo(expected[1], 7);
    expect(point[2]).toBeCloseTo(300, 3);
    // One read to list the tiles and one to look up their neighbors, not one per tile.
    expect(tilesetReads).toBe(2);
    expect(meshes.size).toBe(16);
    // A drawn tile takes the mesh of the pick: the same loaded neighbors give the same mesh.
    for (const tile of tiles) {
      const {props} = layer.renderSubLayers({id: tile.id, data: tile.content, tile}) as any;
      expect(props.mesh).toBe(meshes.get(tile.id));
    }
  });
});

describe('BasemapLayer terrain', () => {
  const viewport = new WebMercatorViewport({width: 128, height: 128, zoom: 2});

  let rendered: BasemapLayer | null = null;

  function renderBasemap(style: any, layerViewport: unknown = viewport, props: object = {}) {
    const basemap = new BasemapLayer({id: 'test', style, ...props});
    rendered = basemap;
    basemap.initializeState();
    basemap.state.resolvedStyle = style;
    basemap.context = {viewport: layerViewport} as any;
    const layers = basemap.renderLayers() as any[];
    return {basemap, layers};
  }

  afterEach(() => {
    rendered?.finalizeState();
    rendered = null;
  });

  test('draws the basemap on a surface from the terrain source', () => {
    const style = getStyle({source: 'dem', exaggeration: 3});
    const {basemap, layers} = renderBasemap(style);
    const [surface, ...others] = layers;
    expect(surface).toBeInstanceOf(TerrainTileLayer);
    expect(surface.id).toBe('test:terrain');
    expect(surface.props.exaggeration).toBe(3);
    expect(surface.props.tileSize).toBe(256);
    // The surface shares the decoded tiles of the source with its hillshade layers.
    expect(surface.props.data).toBeInstanceOf(Tileset2D);
    expect(basemap.state.tilesets.get(style.sources.dem)).toBe(surface.props.data);
    expect(others.length).toBeGreaterThan(0);
    for (const layer of others) {
      expect(layer.props.extensions.map((extension: any) => extension.constructor.extensionName)).toContain(
        'TerrainExtension'
      );
    }
  });

  test.each(['failed', 'empty', 'populated'])('terrain surface for a %s DEM request', async result => {
    const style = getStyle({source: 'dem'});
    style.sources.dem = {...DEM_SOURCE, maxzoom: 0};
    const onError = vi.fn();
    const onTileLoad = vi.fn();
    const {layers} = renderBasemap(style, viewport, {onError, onTileLoad});
    const onTileError = vi.fn(layers[0].props.onTileError);
    const surface = layers[0].clone({onTileError});
    const tileset = surface.props.data;
    const error = new Error('DEM fixture');
    const dem = demOf(2, () => 100);
    tileset.setOptions({getTileData: async () => {
      if (result === 'failed') throw error;
      return result === 'empty' ? null : dem;
    }});
    surface.context = {viewport};
    surface.initializeState();
    surface.setState = (state: object) => Object.assign(surface.state, state);
    const update = () => surface.updateState({changeFlags: {}});
    const hasFlatSurface = () => surface.renderLayers().flat().some(
      (layer: {id: string} | undefined) => layer?.id === 'test:terrain-flat'
    );
    try {
      update();
      expect(hasFlatSurface()).toBe(true);
      const [tile] = tileset.tiles;
      expect(tile).toBeInstanceOf(Tile2D);
      await tile.whenReady();
      update();
      expect(surface.getTileLoadingState(viewport.id)).toEqual({
        loaded: result === 'failed' ? 0 : 1, failed: result === 'failed' ? 1 : 0, pending: 0
      });
      if (result === 'failed') {
        expect(tile.contentState).toBe('failed');
        expect(tile.contentReady).toBe(false);
        expect(tile.error).toBe(error);
        expect(onTileError).toHaveBeenCalledExactlyOnceWith(error, tile);
        expect(onError).toHaveBeenCalledTimes(1);
        const reported = onError.mock.calls[0][0];
        expect(reported.cause).toBe(error);
        expect(reported.kind).toBe('tile');
        expect(reported.sourceId).toBe('dem');
        expect(reported.tile).toEqual({x: 0, y: 0, z: 0});
        expect(onTileLoad).not.toHaveBeenCalled();
        expect(surface.isLoaded).toBe(true);
        expect(hasFlatSurface()).toBe(true);
        expect(surface.state.tileLayers.get(tile.id)).toEqual([]);
      } else {
        expect(tile.contentReady).toBe(true);
        expect(onError).not.toHaveBeenCalled();
        expect(onTileLoad).toHaveBeenCalledTimes(1);
        const header = onTileLoad.mock.calls[0][0];
        expect(header.isLoaded).toBe(true);
        expect(header.content).toBe(tile.content);
        expect(surface.isLoaded).toBe(result === 'empty');
        expect(hasFlatSurface()).toBe(result === 'populated');
        const meshes = surface.state.tileLayers.get(tile.id);
        expect(meshes).toHaveLength(1);
        // Node has no GPU. Simulate deck.gl finishing the mesh model.
        vi.spyOn(meshes[0], 'isLoaded', 'get').mockReturnValue(true);
        expect(surface.isLoaded).toBe(true);
        expect(hasFlatSurface()).toBe(false);
        surface.state.tileLayers.set(tile.id, []);
        expect(surface.isLoaded).toBe(true);
        header.setNeedsReload();
        expect(tile.contentState).toBe('expired');
        expect(header.isLoaded).toBe(false);
      }
    } finally {
      surface.finalizeState();
    }
  });

  test.each([
    ['map', viewport],
    ['globe', new GlobeViewport({width: 128, height: 128, zoom: 2})]
  ])('on a %s, draws the sky behind the surface', (mode, layerViewport) => {
    const style = {...getStyle({source: 'dem'}), sky: {}};
    const {layers} = renderBasemap(style, layerViewport, {mode, atmosphere: true});
    expect(layers[0]).toBeInstanceOf(BasemapSkyLayer);
    expect(layers[1]).toBeInstanceOf(TerrainTileLayer);
    const skyLayers = layers.filter(layer => layer instanceof BasemapSkyLayer);
    expect(skyLayers.map(layer => layer.props.pass)).toEqual(
      mode === 'globe' ? ['sky', 'atmosphere'] : ['sky']
    );
    // The atmosphere is in front of the globe.
    expect(layers.at(-1) === skyLayers.at(-1)).toBe(mode === 'globe');
  });

  test('a basemap with its own TerrainExtension gets no second one', () => {
    const extension = new TerrainExtension();
    const {layers} = renderBasemap(getStyle({source: 'dem'}), viewport, {extensions: [extension]});
    const [, ...others] = layers;
    expect(others.length).toBeGreaterThan(0);
    for (const layer of others) {
      const terrainExtensions = layer.props.extensions.filter(
        (other: any) => other.constructor.extensionName === 'TerrainExtension'
      );
      expect(terrainExtensions).toEqual([extension]);
    }
  });

  test('the flat surface keeps the zoom-0 tiles below zoom 0', () => {
    const {layers} = renderBasemap(getStyle({source: 'dem'}));
    const surface = layers[0] as TerrainTileLayer;
    // The fallback surface under the DEM tiles, as `renderLayers` adds it while tiles load.
    const flat = (surface as any).renderFlatSurface();
    const globe = new GlobeViewport({longitude: 0, latitude: 80, zoom: -3, width: 512, height: 512});
    const {tileSize, minZoom, maxZoom, extent} = flat.props;
    const indices = flat.props.adapter.getTileIndices({viewState: globe, tileSize, minZoom, maxZoom, extent});
    expect(indices.length).toBeGreaterThan(0);
    expect(indices.every((index: TileIndex) => index.z === 0)).toBe(true);
  });

  test('draws flat without terrain', () => {
    const {layers} = renderBasemap(getStyle(undefined));
    expect(layers.some(layer => layer instanceof TerrainTileLayer)).toBe(false);
    for (const layer of layers) {
      expect(layer.props.extensions).toEqual([]);
    }
  });

  test('draws flat in a projected view', async () => {
    const crs = await projectionEngine.getCRS('EPSG:32632');
    const projected = new CustomProjectionViewport({crs, center: [0, 0, 0], zoom: 2, width: 128, height: 128});
    const {layers} = renderBasemap(getStyle({source: 'dem'}), projected);
    expect(layers.some(layer => layer instanceof TerrainTileLayer)).toBe(false);
  });
});
