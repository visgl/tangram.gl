// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest';
import {
  LayerManager,
  WebMercatorViewport,
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  type FilterContext,
  type Layer,
  type Viewport
} from '@deck.gl/core';
import {SimpleMeshLayer} from '@deck.gl/mesh-layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {Tile2D, Tileset2D, type TileIndex} from '@loaders.gl/tiles/tileset-2d';
import {MaskExtension, _TerrainExtension as TerrainExtension} from '@deck.gl/extensions';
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

/** A black color that is opaque at the zoom `from` and transparent at the zoom `to`. */
function getFadingColor(from: number, to: number): unknown {
  return ['interpolate', ['linear'], ['zoom'], from, 'rgba(0, 0, 0, 1)', to, 'rgba(0, 0, 0, 0)'];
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
    // 5 x 5 grid points, and on each side a skirt point below each of the 5 edge points.
    expect(mesh.header.vertexCount).toBe(25 + 20);
    expect(positions.length).toBe(45 * 3);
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
    expect(Math.max(...mesh.indices.value)).toBe(44);
    expect(mesh.header.boundingBox[1]).toEqual([90, box.north, 600]);
  });

  test('the skirt hangs below the edge by more than the range of elevations', () => {
    const mesh = createTerrainMesh(demOf(4, x => x * 100), box, 1);
    const positions = mesh.attributes.POSITION.value;
    // The first skirt point is below the north-west corner.
    expect(positions[25 * 3]).toBe(positions[0]);
    expect(positions[25 * 3 + 2]).toBeLessThan(positions[2] - 300);
  });

  test('the surface faces up, and the skirt faces outward: a culled back face never shows', () => {
    const mesh = createTerrainMesh(demOf(4, x => x * 100), box, 1);
    const positions = mesh.attributes.POSITION.value;
    const indices = mesh.indices.value;
    const pointAt = (index: number) => [0, 1, 2].map(axis => positions[index * 3 + axis]);
    for (let offset = 0; offset < indices.length; offset += 3) {
      const [a, b, c] = [0, 1, 2].map(corner => pointAt(indices[offset + corner]));
      const [u, v] = [b, c].map(point => point.map((value, axis) => value - a[axis]));
      // Counterclockwise from the front, as in WebGL and WebGPU.
      const normal = [0, 1, 2].map(
        axis => u[(axis + 1) % 3] * v[(axis + 2) % 3] - u[(axis + 2) % 3] * v[(axis + 1) % 3]
      );
      if (offset < 16 * 6) {
        expect(normal[2]).toBeGreaterThan(0);
      } else {
        const fromCenter = [(box.west + box.east) / 2, (box.south + box.north) / 2].map(
          (value, axis) => (a[axis] + b[axis] + c[axis]) / 3 - value
        );
        expect(normal[0] * fromCenter[0] + normal[1] * fromCenter[1]).toBeGreaterThan(0);
      }
    }
  });

  test('the skirt reaches a flat neighbor at sea level, and lower neighbors', () => {
    // A plateau tile of zoom 11, beside tiles without data, which are flat at 0 m.
    const size = 360 / 2 ** 11;
    const zoom11 = {west: 0, south: 0, east: size, north: size};
    const plateau = createTerrainMesh(demOf(4, () => 2000), zoom11, 1).attributes.POSITION.value;
    const flat = createTerrainMesh(demOf(1, () => 0), zoom11, 0).attributes.POSITION.value;
    // As MapLibre GL JS: a skirt of at least a fifth of the tile width, below sea level.
    const skirtLength = (2 * Math.PI * 6378137) / 2 ** 11 / 5;
    for (let index = 25; index < 45; index++) {
      expect(plateau[index * 3 + 2]).toBeLessThanOrEqual(-skirtLength);
    }
    for (let index = 4; index < 12; index++) {
      expect(flat[index * 3 + 2]).toBeLessThanOrEqual(-skirtLength);
    }
  });

  test.each([2000, -4000])('the skirt ends at sea level where the poles of a globe start: %i m', elevation => {
    const limit = 85.0511287798066;
    const world = {west: -180, south: -limit, east: 180, north: limit};
    const mesh = createTerrainMesh(demOf(4, () => elevation), world, 1);
    const positions = mesh.attributes.POSITION.value;
    const pointAt = (index: number) => [...positions.slice(index * 3, index * 3 + 3)];
    // The sides are in the order north, east, south, west.
    const [north, east, south, west] = [0, 1, 2, 3].map(side =>
      [0, 1, 2, 3, 4].map(index => pointAt(25 + side * 5 + index))
    );
    const longitudes = [-180, -90, 0, 90, 180];
    const edge = Math.fround(limit);
    expect(north).toEqual(longitudes.map(longitude => [longitude, edge, 0]));
    expect(south).toEqual([...longitudes].reverse().map(longitude => [longitude, -edge, 0]));
    for (const [, , height] of [...east, ...west]) expect(height).toBeLessThan(-1_000_000);
  });

  test.each([0, 15, 22])('at zoom %i, only the outer rows of tiles have such a skirt', zoom => {
    const toLatitude = (row: number) =>
      (Math.atan(Math.sinh(Math.PI * (1 - row / 2 ** (zoom - 1)))) * 180) / Math.PI;
    const getSkirtHeights = (row: number) => {
      const tile = {west: 0, south: toLatitude(row + 1), east: 360 / 2 ** zoom, north: toLatitude(row)};
      const positions = createTerrainMesh(demOf(4, () => -4000), tile, 1).attributes.POSITION.value;
      // The first points of the skirts in the north and in the south
      return [25, 35].map(index => positions[index * 3 + 2]);
    };
    const last = 2 ** zoom - 1;
    expect(getSkirtHeights(0)[0]).toBe(0);
    expect(getSkirtHeights(last)[1]).toBe(0);
    if (last > 0) {
      const inner = [getSkirtHeights(0)[1], ...getSkirtHeights(1), ...getSkirtHeights(last - 1), getSkirtHeights(last)[0]];
      for (const height of inner) expect(height).toBeLessThan(-4000);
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
    expect(mesh.header.vertexCount).toBe(129 * 129 + 4 * 129);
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
  /** The mesh layer that draws the colors of one tile. */
  function renderTile(tile: ReturnType<typeof demTileAt>, props: object = {}): any {
    const layer = terrainLayerWith([tile]).clone(props) as TerrainTileLayer;
    (layer as any).state = {tileset: {tiles: [tile]}};
    // As in `TileLayer.renderLayers`, a tile gets the props of the layer.
    return layer.renderSubLayers({...layer.props, id: 'tile', data: tile.content, tile})!.at(-1);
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

  test('a mesh shows the draped layers only: it has no opacity, shadow or pick of its own', () => {
    const tile = demTileAt(26, 12, 6, demOf(4, () => 100));
    const {props} = renderTile(tile, {opacity: 0.5, pickable: true, shadowEnabled: true});
    expect(props.operation).toBe('terrain+draw');
    expect(props.getColor).toEqual([0, 0, 0, 0]);
    expect(props.opacity).toBe(1);
    expect(props.shadowEnabled).toBe(false);
    expect(props.pickable).toBe(false);
  });

  test('another sky changes the fog, and keeps the mesh', () => {
    const tile = demTileAt(26, 12, 6, demOf(4, () => 100));
    const plain = renderTile(tile).props;
    expect(plain.sky).toBeNull();
    for (const sky of [{}, {'fog-ground-blend': 0.2}]) {
      const {props} = renderTile(tile, {sky});
      expect(props.sky).toBe(sky);
      expect(props.mesh).toBe(plain.mesh);
      // deck.gl compares the extensions: other ones would make the shaders again.
      expect(props.extensions).toBe(plain.extensions);
      expect(props.extensions.map((extension: any) => extension.constructor.extensionName)).toEqual([
        'TerrainFogExtension',
        'TerrainAntimeridianExtension',
        'TerrainSurfaceExtension'
      ]);
    }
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
      expect(point[2]).toBeCloseTo(1000, 3);
      const [x, y] = pitched.project(point);
      expect(x).toBeCloseTo(pixel[0], 3);
      expect(y).toBeCloseTo(pixel[1], 3);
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

  test('meets the mesh in each copy of the world of a repeated map', () => {
    // The first tile of the world, east of the last one.
    const tile = demTileAt(0, 512, 10, demOf(8, () => 1000));
    const {north, south} = tile.bbox;
    const viewport = new WebMercatorViewport({
      width: 512,
      height: 512,
      longitude: 180,
      latitude: (north + south) / 2,
      zoom: 10,
      repeat: true
    });
    const layer = terrainLayerWith([tile]);
    const [longitude, , elevation] = layer.unprojectOnSurface(viewport, [384, 256])!;
    expect(longitude).toBeGreaterThan(180);
    expect(elevation).toBeCloseTo(1000, 3);
    expect(layer.unprojectOnSurface(viewport, [128, 256])![2]).toBeCloseTo(0, 3);
  });

  test.each([
    ['a map', 512, {longitude: 0.17}],
    ['a copy of the world', 0, {longitude: 180.17, repeat: true}]
  ])('meets the near slope of a mountain above the horizon: %s', (_name, x, props) => {
    // A wall from the DEM row 26 to 31 of a tile north of the equator.
    const tile = demTileAt(x, 511, 10, demOf(64, (_column, row) => (row >= 26 && row < 32 ? 5000 : 0)));
    const {north, south} = tile.bbox;
    const latitudeAt = (row: number) => north + ((south - north) * row) / 64;
    const viewport = new WebMercatorViewport({
      width: 128,
      height: 128,
      latitude: 0.05,
      zoom: 10,
      pitch: 80,
      ...props
    });
    const layer = terrainLayerWith([tile]);
    let isAboveHorizon = false;
    for (const row of [31.5, 32, 32.5]) {
      // The slope goes down from 5000 m at the corner of row 31 to 0 at that of row 33.
      const point = [props.longitude, latitudeAt(row), 2500 * (33 - row)];
      const pixel = viewport.project(point).slice(0, 2);
      isAboveHorizon ||= viewport.unproject(pixel)[1] < 0.05;
      const [longitude, latitude, elevation] = layer.unprojectOnSurface(viewport, pixel)!;
      expect(longitude).toBeCloseTo(point[0], 4);
      expect(latitude).toBeCloseTo(point[1], 4);
      expect(elevation).toBeCloseTo(point[2], -1);
    }
    expect(isAboveHorizon).toBe(true);
    // The sky above the wall
    expect(layer.unprojectOnSurface(viewport, [64, 0])).toBeNull();
  });

  test('meets the surface where it is drawn at a high latitude', () => {
    const tiles = [54, 55, 56, 57].flatMap(y =>
      [127, 128].map(x => demTileAt(x, y, 8, demOf(8, () => 8000)))
    );
    const viewport = new WebMercatorViewport({
      width: 512,
      height: 1024,
      longitude: 0,
      latitude: 70,
      zoom: 8,
      pitch: 60
    });
    const layer = terrainLayerWith(tiles);
    for (const latitude of [69.7, 70, 71, 71.5]) {
      const point = [0.1, latitude, 8000];
      const [x, y] = viewport.project(point);
      expect([y > 0, y < 1024]).toEqual([true, true]);
      const result = layer.unprojectOnSurface(viewport, [x, y])!;
      expect(result[0]).toBeCloseTo(point[0], 5);
      expect(result[1]).toBeCloseTo(point[1], 5);
      expect(result[2]).toBeCloseTo(8000, 3);
    }
  });

  test('meets the edge of a mesh that a higher tile beside it raises', () => {
    // The points of the common edge are at the mean height of both tiles. The view does not draw the higher one.
    const tile = demTileAt(300, 400, 10, demOf(8, () => 0));
    const higherTile = demTileAt(301, 400, 10, demOf(8, () => 1000));
    const {west, east, north, south} = tile.bbox;
    const viewport = new WebMercatorViewport({
      id: 'main',
      width: 256,
      height: 256,
      // The middle of the last of the 8 columns of the mesh
      longitude: east - (east - west) / 16,
      latitude: (north + south) / 2,
      zoom: 10
    });
    const layer = terrainLayerWith([tile, higherTile]);
    (layer as any).state.tilesetViews = new Map([
      ['main', {isTileVisible: ({id}: {id: string}) => id === tile.id}]
    ]);
    expect(layer.unprojectOnSurface(viewport, [128, 128])?.[2]).toBeCloseTo(250, 3);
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
    expect(point[2]).toBeCloseTo(300, 3);
    const [x, y] = viewport.project(point);
    expect(x).toBeCloseTo(128, 3);
    expect(y).toBeCloseTo(128, 3);
    // One read to list the tiles and one to look up their neighbors, not one per tile.
    expect(tilesetReads).toBe(2);
    expect(meshes.size).toBe(16);
    // A drawn tile takes the mesh of the pick: the same loaded neighbors give the same mesh.
    for (const tile of tiles) {
      const layers = layer.renderSubLayers({id: tile.id, data: tile.content, tile})!;
      expect(layers.length).toBeGreaterThan(0);
      for (const {props} of layers as any[]) expect(props.mesh).toBe(meshes.get(tile.id));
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

  test('on a globe, the background draws its poles without the surface, whose tiles end before them', () => {
    const globe = new GlobeViewport({width: 512, height: 512, longitude: 0, latitude: 80, zoom: 1});
    const isDraped = (layer: any) =>
      (layer.props.extensions || []).some((extension: any) => extension instanceof TerrainExtension);
    const getLatitudes = ({props: {data}}: any): number[] => data.flat().map(([, latitude]: number[]) => latitude);
    const fallback = {...getStyle({source: 'dem'}), layers: []};
    for (const [style, background] of [[getStyle({source: 'dem'}), 'background'], [fallback, 'background-fallback']]) {
      style.sky = {};
      const props = {mode: 'globe', poleColor: [10, 20, 30], atmosphere: true};
      const {layers} = renderBasemap(style, globe, props);
      // Before the surface: they hide its skirts, which are inside the globe.
      expect(layers.slice(0, 5).map(({id}) => id)).toEqual([
        'test-root-sky',
        `test:poles:test-${background}`,
        'test:poles:test-background-north-pole',
        'test:terrain',
        `test-${background}`
      ]);
      const poles = layers.slice(1, 3);
      expect(poles.map(isDraped)).toEqual([false, false]);
      // The outer tiles end at this latitude.
      const limit = 85.0511287798066;
      const [backgroundLatitudes, northLatitudes] = poles.map(getLatitudes);
      expect(new Set(backgroundLatitudes.map(Math.abs))).toEqual(new Set([limit, 90]));
      expect(Math.min(...backgroundLatitudes)).toBe(-90);
      expect(new Set(northLatitudes)).toEqual(new Set([limit, 90]));
      // They draw as the layers that they complete.
      for (const [pole, id] of [[poles[0], background], [poles[1], 'background-north-pole']]) {
        const layer = layers.find(candidate => candidate.id === `test-${id}`);
        expect(isDraped(layer)).toBe(true);
        expect(pole.props.getFillColor).toEqual(layer.props.getFillColor);
        expect(pole.props.parameters).toEqual(layer.props.parameters);
      }
      rendered?.finalizeState();
      rendered = null;
    }
    // A map has no poles, and without a terrain the background draws them itself.
    for (const [style, view] of [
      [getStyle({source: 'dem'}), viewport],
      [getStyle(undefined), globe]
    ]) {
      const {layers} = renderBasemap(style, view);
      expect(layers.filter(({id}) => id.includes(':poles:')).map(({id}) => id)).toEqual([]);
      rendered?.finalizeState();
      rendered = null;
    }
  });

  test('the poles of a globe have the extensions of the app, but no TerrainExtension', () => {
    const globe = new GlobeViewport({width: 512, height: 512, longitude: 0, latitude: 80, zoom: 1});
    const extensions = [new MaskExtension(), new TerrainExtension()];
    const {layers} = renderBasemap(getStyle({source: 'dem'}), globe, {mode: 'globe', extensions});
    const poles = layers.filter(({id}) => id.includes(':poles:'));
    const getNames = ({props}: any) => props.extensions.map((extension: any) => extension.constructor.extensionName);
    // With a TerrainExtension, deck.gl would drape them on the surface, which does not reach the poles.
    expect(poles.map(getNames)).toEqual([['MaskExtension'], ['MaskExtension']]);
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
      (layer: any) => layer?.id.startsWith('test:terrain-view-') && layer.props.mesh.header.boundingBox[1][2] === 0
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
        expect(hasFlatSurface()).toBe(result === 'empty');
        const meshes = surface.state.tileLayers.get(tile.id);
        expect(meshes).toHaveLength(result === 'empty' ? 0 : 1);
        // Node has no GPU. Simulate deck.gl finishing the mesh model.
        for (const mesh of meshes) vi.spyOn(mesh, 'isLoaded', 'get').mockReturnValue(true);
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
    const isGround = (layer: Layer) => layer instanceof TerrainTileLayer || layer.id.includes(':poles:');
    expect(layers.findIndex(isGround)).toBe(1);
    const skyLayers = layers.filter(layer => layer instanceof BasemapSkyLayer);
    expect(skyLayers.map(layer => layer.props.pass)).toEqual(
      mode === 'globe' ? ['sky', 'atmosphere'] : ['sky']
    );
    // The atmosphere is in front of the globe.
    expect(layers.at(-1) === skyLayers.at(-1)).toBe(mode === 'globe');
    // With a TerrainExtension, deck.gl would drape them on the surface.
    expect(skyLayers.flatMap(layer => layer.props.extensions)).toEqual([]);
  });

  test('the surface has the fog of the sky with atmosphere: true', () => {
    const style = {...getStyle({source: 'dem'}), sky: {'fog-ground-blend': 0.2}};
    for (const atmosphere of [true, false]) {
      const {layers} = renderBasemap(style, viewport, {atmosphere});
      const surface: any = layers.find(layer => layer instanceof TerrainTileLayer);
      expect(surface.props.sky).toBe(atmosphere ? style.sky : null);
      expect(surface.props.fogOnEmptyGround).toBe(true);
      rendered?.finalizeState();
    }
  });

  test('an extension of the app can cut the basemap: the fog shows on its layers only', () => {
    const style = {...getStyle({source: 'dem'}), sky: {}};
    const {layers} = renderBasemap(style, viewport, {extensions: [new MaskExtension()]});
    const surface: any = layers.find(layer => layer instanceof TerrainTileLayer);
    expect(surface.props.fogOnEmptyGround).toBe(false);
  });

  test.each([
    ['a translucent fog color', {'fog-color': 'rgba(0, 0, 0, 0.5)'}, true, [true, false]],
    ['a translucent horizon color', {'horizon-color': 'rgba(0, 0, 0, 0.5)'}, true, [true, false]],
    // The layers stay the same up to a zoom of 2.25, but the fog follows the zoom of each frame.
    ['a fog color that fades from zoom 2', {'fog-color': getFadingColor(2, 2.2)}, true, [true, false]],
    ['a fog color that appears up to zoom 2', {'fog-color': getFadingColor(1.8, 1.9)}, true, [true, false]],
    ['a fog color that fades from zoom 3', {'fog-color': getFadingColor(3, 4)}, true, [false, false]],
    ['opaque colors', {'fog-color': '#ff0000'}, true, [false, false]],
    ['no fog', {'fog-color': 'rgba(0, 0, 0, 0.5)'}, false, [false, false]]
  ])('the meshes draw their depth first for a translucent fog: %s', (_name, sky, atmosphere, expected) => {
    const translucent = [viewport, new GlobeViewport({width: 128, height: 128, zoom: 2})].map(layerViewport => {
      const {layers} = renderBasemap({...getStyle({source: 'dem'}), sky}, layerViewport, {atmosphere});
      rendered?.finalizeState();
      return layers.find(layer => layer instanceof TerrainTileLayer)!.props.translucent;
    });
    // A globe has no fog.
    expect(translucent).toEqual(expected);
  });

  test.each([
    ['an opaque background', {}, {}, [false, false]],
    ['a translucent color', {paint: {'background-color': 'rgba(0, 0, 0, 0.5)'}}, {}, [true, true]],
    ['a translucent background', {paint: {'background-opacity': 0.5}}, {}, [true, true]],
    ['a pattern without its image', {paint: {'background-pattern': 'dots'}}, {}, [true, true]],
    // Without a background, a globe has an opaque color of its own.
    ['a hidden background', {layout: {visibility: 'none'}}, {}, [true, false]],
    ['a background from another zoom', {minzoom: 5}, {}, [true, false]],
    ['an extension of the app, which can cut the background', {}, {extensions: [new MaskExtension()]}, [true, true]]
  ])('the meshes draw their depth first where something can show through: %s', (_name, background, props, expected) => {
    const views = [
      ['map', viewport],
      ['globe', new GlobeViewport({width: 128, height: 128, zoom: 2})]
    ];
    const translucent = views.map(([mode, layerViewport]) => {
      const style = getStyle({source: 'dem'});
      Object.assign(style.layers[0], background);
      const {layers} = renderBasemap(style, layerViewport, {mode, ...props});
      rendered?.finalizeState();
      return layers.find(layer => layer instanceof TerrainTileLayer)!.props.translucent;
    });
    expect(translucent).toEqual(expected);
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

describe('the flat tiles around the DEM tiles', () => {
  /** A view of the tiles around longitude and latitude 0. */
  const getView = (zoom: number, props: object = {}) =>
    new WebMercatorViewport({id: 'main', width: 256, height: 256, longitude: 0, latitude: 0, zoom, ...props});
  const FOUR_TILES = ['2/1/1', '2/1/2', '2/2/1', '2/2/2'];

  let manager: LayerManager;
  let tileset: Tileset2D;
  let getTileData: (index: TileIndex) => DemTile | null | Promise<DemTile | null>;

  beforeEach(() => {
    manager = new LayerManager(new NullDevice({}), {viewport: getView(2)});
    getTileData = () => demOf(2, () => 100);
    tileset = new Tileset2D({getTileData: async ({index}: any) => getTileData(index)} as any);
  });

  afterEach(() => {
    manager.setLayers([]);
    manager.finalize();
  });

  /** Moves the view, and gives the terrain layer its props. By default, each mesh has one layer. */
  function updateTerrain(viewport: Viewport, props = {}): void {
    const onTileError = () => {};
    const id = 'terrain';
    manager.activateViewport(viewport);
    manager.setLayers([
      new TerrainTileLayer({id, data: tileset, exaggeration: 1, translucent: false, onTileError, ...props} as any)
    ]);
    for (const layer of manager.getLayers()) layer.activateViewport(viewport);
    while (manager.needsUpdate()) manager.updateLayers();
  }

  /** The mesh layers that a pass draws in a view, or that show in the pixels of a `cullRect`. */
  function getDrawnLayers(viewport: Viewport, cullRect?: FilterContext['cullRect']): Layer[] {
    const isDrawn = (layer: Layer) => {
      for (let child = layer; child.parent; child = child.parent) {
        const parent = child.parent as unknown as {filterSubLayer(context: FilterContext): boolean};
        const isPicking = Boolean(cullRect);
        const renderPass = isPicking ? 'picking' : 'screen';
        if (!parent.filterSubLayer({layer: child, viewport, isPicking, renderPass, cullRect})) {
          return false;
        }
      }
      return true;
    };
    return manager.getLayers().filter(layer => layer instanceof SimpleMeshLayer && isDrawn(layer));
  }

  /** The indexes of the DEM tiles, of the flat tiles and of the parts of DEM tiles among `layers`. */
  type TileNames = {dem: string[]; flat: string[]; parts?: string[]};

  function getTileNames(layers: Layer[]): TileNames {
    const names = {dem: [] as string[], flat: [] as string[], parts: [] as string[]};
    for (const layer of layers) {
      const {tile, mesh} = layer.props as any;
      const {x, y, z} = tile.index;
      const isRaised = mesh.header.boundingBox[1][2] !== 0;
      const type = !layer.id.startsWith('terrain-view-') ? 'dem' : isRaised ? 'parts' : 'flat';
      names[type].push(`${z}/${x}/${y}`);
    }
    const {dem, flat, parts} = names;
    return {dem: dem.sort(), flat: flat.sort(), ...(parts.length && {parts: parts.sort()})};
  }

  /** The tiles that a view draws after the DEM tiles load. */
  async function getDrawnTiles(viewport: Viewport, props = {}): Promise<TileNames> {
    updateTerrain(viewport, props);
    for (let index = 0; index < 10; index++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      while (manager.needsUpdate()) manager.updateLayers();
    }
    return getTileNames(getDrawnLayers(viewport));
  }

  test('do not draw where a DEM tile draws', async () => {
    expect(await getDrawnTiles(getView(2))).toEqual({dem: FOUR_TILES, flat: []});
  });

  test('draw in the first frame of a view, before a DEM tile loads', async () => {
    updateTerrain(getView(2));
    expect(getTileNames(getDrawnLayers(getView(2)))).toEqual({dem: [], flat: FOUR_TILES});
    await getDrawnTiles(getView(2));
    // The view jumps to other tiles.
    const other = getView(2, {longitude: 135});
    updateTerrain(other);
    expect(getTileNames(getDrawnLayers(other))).toEqual({dem: [], flat: ['2/3/1', '2/3/2']});
  });

  test('keep the zoom-0 tile below zoom 0', () => {
    const views = [
      getView(-3),
      new GlobeViewport({id: 'main', longitude: 0, latitude: 80, zoom: -3, width: 512, height: 512})
    ];
    for (const view of views) {
      updateTerrain(view);
      expect(getTileNames(getDrawnLayers(view))).toEqual({dem: [], flat: ['0/0/0']});
    }
  });

  test('have the zoom of the view above the maxzoom of the source', async () => {
    tileset = new Tileset2D({getTileData: async () => null, maxZoom: 1} as any);
    expect(await getDrawnTiles(getView(1), {maxZoom: 1})).toEqual({
      dem: [],
      flat: ['1/0/0', '1/0/1', '1/1/0', '1/1/1']
    });
    expect(await getDrawnTiles(getView(2), {maxZoom: 1})).toEqual({dem: [], flat: FOUR_TILES});
  });

  test('are flat meshes with a skirt, and draw as the meshes of the DEM tiles', async () => {
    const view = getView(2);
    updateTerrain(view, {exaggeration: 3});
    for (const layer of getDrawnLayers(view)) {
      const {mesh, tile, parameters} = layer.props as any;
      const {boundingBox} = mesh.header;
      expect(boundingBox[1][2]).toBe(0);
      expect(boundingBox[0][2]).toBeLessThan(-1_000_000);
      const {west, south, east, north} = tile.bbox;
      expect(boundingBox.map((corner: number[]) => corner.slice(0, 2))).toEqual([[west, south], [east, north]]);
      // The bounds of deck.gl's texture of the draped layers.
      expect(tile.boundingBox).toEqual([[west, south], [east, north]]);
      expect(parameters.cullMode).toBe('back');
    }
    const [flat] = getDrawnLayers(view);
    await getDrawnTiles(view);
    const [dem] = getDrawnLayers(view);
    expect(dem.id).not.toBe(flat.id);
    expect(dem.props.parameters).toEqual(flat.props.parameters);
  });

  test.each([
    [0, 128],
    [2, 32],
    [5, 16],
    [22, 16]
  ])('follow the curve of a globe at zoom %i with %i squares on a side', (zoom, segments) => {
    const view = getView(zoom);
    updateTerrain(view);
    const [layer] = getDrawnLayers(view);
    expect((layer.props as any).tile.index.z).toBe(zoom);
    expect((layer.props as any).mesh.header.vertexCount).toBe((segments + 1) * (segments + 5));
  });

  test('stay the same layers while the view moves', () => {
    updateTerrain(getView(2));
    const layers = getDrawnLayers(getView(2));
    expect(layers).toHaveLength(4);
    const moved = getView(2, {longitude: 5});
    manager.activateViewport(moved);
    for (const layer of manager.getLayers()) layer.activateViewport(moved);
    manager.updateLayers();
    const next = getDrawnLayers(moved);
    expect(next).toHaveLength(4);
    expect(next.filter(layer => !layers.includes(layer)).map(({id}) => id)).toEqual([]);
  });

  test('take another sky, and keep their meshes and models', () => {
    const view = getView(2);
    updateTerrain(view);
    const getMeshes = () => getDrawnLayers(view).map(({props}) => (props as any).mesh);
    const getModels = () => getDrawnLayers(view).map(({state}) => (state as any).model);
    const [meshes, models] = [getMeshes(), getModels()];
    expect(models.filter(Boolean)).toHaveLength(4);
    const sky = {'fog-ground-blend': 0.2};
    updateTerrain(view, {sky, fogOnEmptyGround: false});
    const layers = getDrawnLayers(view);
    expect(layers).toHaveLength(4);
    for (const {props} of layers) expect(props).toMatchObject({sky, fogOnEmptyGround: false});
    expect(getMeshes().map(mesh => meshes.indexOf(mesh))).toEqual([0, 1, 2, 3]);
    expect(getModels().map(model => models.indexOf(model))).toEqual([0, 1, 2, 3]);
  });

  test('where something shows through, all meshes draw their depth before the first color', async () => {
    getTileData = ({x}) => (x === 1 ? demOf(2, () => 100) : null);
    const view = getView(2);
    await getDrawnTiles(view, {translucent: true});
    const layers = getDrawnLayers(view);
    expect(layers).toHaveLength(8);
    const [depths, colors] = [layers.slice(0, 4), layers.slice(4)];
    expect(getTileNames(colors)).toEqual({dem: ['2/1/1', '2/1/2'], flat: ['2/2/1', '2/2/2']});
    expect(depths.map(({id}) => id)).toEqual(colors.map(({id}) => `${id}-depth`));
    depths.forEach(({props: depthProps}, index) => {
      const {props} = colors[index];
      // The same mesh, shaders and draw index give the same depth.
      for (const name of ['mesh', 'extensions', '_offset', 'coordinateSystem', 'coordinateOrigin']) {
        expect((depthProps as any)[name], name).toBe((props as any)[name]);
      }
      expect(depthProps.parameters).toEqual({...props.parameters, colorMask: 0});
      expect([depthProps.operation, props.operation]).toEqual(['draw', 'terrain+draw']);
    });
  });

  test('a pick draws the flat tile at its pixel', () => {
    const view = getView(2);
    updateTerrain(view);
    for (const [x, y, name] of [[64, 64, '2/1/1'], [192, 64, '2/2/1'], [64, 192, '2/1/2']] as const) {
      const drawn = getDrawnLayers(view, {x, y, width: 1, height: 1});
      expect(getTileNames(drawn)).toEqual({dem: [], flat: [name]});
    }
  });

  test('draw where a DEM tile failed or has no data, and outside the bounds of the source', async () => {
    getTileData = ({x, y}) => {
      if (x === 1 && y === 1) return Promise.reject(new Error('DEM'));
      return x === 2 && y === 1 ? null : demOf(2, () => 100);
    };
    expect(await getDrawnTiles(getView(2))).toEqual({
      dem: ['2/1/2', '2/2/2'],
      flat: ['2/1/1', '2/2/1']
    });
    const sourceBounds = [0, 0, 180, 85.0511];
    tileset = new Tileset2D({getTileData: async () => demOf(2, () => 100), extent: sourceBounds} as any);
    expect(await getDrawnTiles(getView(2), {sourceBounds, extent: sourceBounds})).toEqual({
      dem: ['2/2/1'],
      flat: ['2/1/1', '2/1/2', '2/2/2']
    });
  });

  test('draw at the edge of the world where the bounds of the source end before the outer tiles', async () => {
    // The outer row of zoom 21 starts at latitude 85.051114.
    const sourceBounds = [-180, -85.0511, 180, 85.0511];
    tileset = new Tileset2D({getTileData: async () => demOf(2, () => 100), extent: sourceBounds} as any);
    const view = getView(21, {latitude: 85.051114});
    const {dem, flat} = await getDrawnTiles(view, {sourceBounds, extent: sourceBounds});
    const getRows = (names: string[]) => [...new Set(names.map(name => name.split('/')[2]))];
    expect(getRows(dem)).toEqual(['1']);
    expect(getRows(flat)).toEqual(['0']);
  });

  test('do not draw under the DEM tiles of another zoom level', async () => {
    await getDrawnTiles(getView(2));
    getTileData = () => new Promise(() => {});
    expect(await getDrawnTiles(getView(4))).toEqual({dem: FOUR_TILES, flat: []});
  });

  test.each([
    ['do not draw under finer DEM tiles that fill a tile', 1100, 16, []],
    [
      'draw around finer DEM tiles that fill a part of a tile, and not under them',
      256,
      4,
      ['3/2/2', '3/2/3', '3/2/4', '3/2/5', '3/3/2', '3/3/5', '3/4/2', '3/4/5', '3/5/2', '3/5/3', '3/5/4', '3/5/5']
    ]
  ])('%s', async (_name, size, count, flat) => {
    const {dem} = await getDrawnTiles(getView(3, {width: size, height: size}));
    expect(dem).toHaveLength(count);
    // The tiles of the next view do not load.
    getTileData = () => new Promise(() => {});
    expect(await getDrawnTiles(getView(2))).toEqual({dem, flat});
  });

  test('draw in each view where that view has no DEM tile', async () => {
    const main = getView(2);
    await getDrawnTiles(main);
    getTileData = () => new Promise(() => {});
    const other = getView(2, {id: 'other', longitude: 90});
    expect(await getDrawnTiles(other)).toEqual({
      dem: ['2/2/1', '2/2/2'],
      flat: ['2/3/1', '2/3/2']
    });
    expect(await getDrawnTiles(main)).toEqual({dem: FOUR_TILES, flat: []});
  });

  test('draw in each of two views at the same time, and are gone with their view', async () => {
    const main = getView(2);
    const other = getView(2, {id: 'other', longitude: 90});
    let viewports = [main, other];
    manager.finalize();
    const deck = {getViewports: () => viewports, _addDefaultEffect: () => {}};
    manager = new LayerManager(new NullDevice({}), {viewport: main, deck} as any);
    // The DEM tiles that only the second view shows do not load.
    getTileData = ({x}) => (x === 3 ? new Promise(() => {}) : demOf(2, () => 100));
    expect(await getDrawnTiles(main)).toEqual({dem: FOUR_TILES, flat: []});
    expect(getTileNames(getDrawnLayers(other))).toEqual({
      dem: ['2/2/1', '2/2/2'],
      flat: ['2/3/1', '2/3/2']
    });
    viewports = [getView(2, {longitude: 0.1})];
    updateTerrain(viewports[0]);
    expect(manager.getLayers().filter(({id}) => id.includes('-view-')).map(({id}) => id)).toEqual([]);
  });

  describe('above the maxzoom of the source', () => {
    const DEM_TILES = ['1/0/0', '1/0/1', '1/1/0', '1/1/1'];
    const PARTS = ['3/3/3', '3/3/4', '3/4/3', '3/4/4'];
    const props = {maxZoom: 1};

    /** The elevation of a mesh at a point. Its triangles are planes in Web Mercator. */
    function getElevation(mesh: any, longitude: number, latitude: number): number {
      const positions = mesh.attributes.POSITION.value;
      const toPlane = (point: number[]) => new WebMercatorViewport({zoom: 0}).projectFlat(point);
      const [x, y] = toPlane([longitude, latitude]);
      for (let i = 0; i < mesh.indices.value.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map(corner => {
          const offset = mesh.indices.value[i + corner] * 3;
          return [...toPlane([positions[offset], positions[offset + 1]]), positions[offset + 2]];
        });
        const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
        const shareB = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (y - a[1])) / area;
        const shareC = ((b[0] - a[0]) * (y - a[1]) - (x - a[0]) * (b[1] - a[1])) / area;
        // The triangles of a skirt have no area here.
        if (Math.abs(area) > 1e-9 && shareB > -1e-6 && shareC > -1e-6 && shareB + shareC < 1 + 1e-6) {
          return a[2] + shareB * (b[2] - a[2]) + shareC * (c[2] - a[2]);
        }
      }
      return NaN;
    }

    beforeEach(() => {
      getTileData = () => demOf(4, (x, y) => 100 + 700 * Math.abs(Math.sin(x * 5 + y * 3)));
      tileset = new Tileset2D({getTileData: async ({index}: any) => getTileData(index), maxZoom: 1} as any);
    });

    test('a view divides the DEM tiles into tiles of its own zoom', async () => {
      expect(await getDrawnTiles(getView(1.4), props)).toEqual({dem: DEM_TILES, flat: []});
      expect(await getDrawnTiles(getView(3), props)).toEqual({dem: [], flat: [], parts: PARTS});
      // At exactly this zoom, the textures of smaller parts have half of the pixels: see `VIEW_TILE_SIZE`.
      expect(await getDrawnTiles(getView(3.5), props)).toEqual({dem: [], flat: [], parts: PARTS});
      const {parts} = await getDrawnTiles(getView(3.51), props);
      expect(parts).toEqual(['4/7/7', '4/7/8', '4/8/7', '4/8/8']);
    });

    // Such a tile appears a zoom level earlier, where deck.gl gives it a texture for half of the size.
    test('a DEM tile of 256 pixels gets another texture where it is larger than that', async () => {
      const options = {...props, tileSize: 256};
      tileset = new Tileset2D({getTileData: async ({index}: any) => getTileData(index), ...options} as any);
      expect(await getDrawnTiles(getView(0.4), options)).toEqual({dem: DEM_TILES, flat: []});
      const meshes = getDrawnLayers(getView(0.4)).map(layer => (layer.props as any).mesh);
      expect(await getDrawnTiles(getView(0.6), options)).toEqual({dem: [], flat: [], parts: DEM_TILES});
      const parts = getDrawnLayers(getView(0.6)).map(layer => (layer.props as any).mesh);
      expect(parts.map(mesh => meshes.indexOf(mesh)).sort()).toEqual([0, 1, 2, 3]);
      expect(await getDrawnTiles(getView(3), options)).toEqual({dem: [], flat: [], parts: PARTS});
    });

    test('the parts have the surface of their DEM tile, and its skirt', async () => {
      await getDrawnTiles(getView(1), props);
      const demMeshes = new Map(getDrawnLayers(getView(1)).map(layer => {
        const {tile, mesh} = layer.props as any;
        return [`${tile.index.x}/${tile.index.y}`, mesh];
      }));
      for (const zoom of [2, 3, 5]) {
        await getDrawnTiles(getView(zoom), props);
        const layers = getDrawnLayers(getView(zoom));
        expect(layers).toHaveLength(4);
        for (const layer of layers) {
          const {tile, mesh} = layer.props as any;
          const demMesh = demMeshes.get(`${tile.index.x >> (zoom - 1)}/${tile.index.y >> (zoom - 1)}`);
          expect(mesh.header.boundingBox[0][2]).toBe(demMesh.header.boundingBox[0][2]);
          const {west, south, east, north} = tile.bbox;
          for (const [u, v] of [[0, 0], [1, 1], [0.1, 0.8], [0.35, 0.3], [0.5, 0.5], [0.9, 0.2]]) {
            const point = [west + u * (east - west), south + v * (north - south)] as const;
            const elevation = getElevation(demMesh, ...point);
            expect(elevation).toBeGreaterThan(100);
            expect(getElevation(mesh, ...point), `${zoom}: ${u}, ${v}`).toBeCloseTo(elevation, 1);
          }
        }
      }
    });

    // deck.gl keeps the texture of the draped layers with the id of the layer.
    test('a part has the id of the flat tile that it replaces', async () => {
      const view = getView(3);
      updateTerrain(view, props);
      const layers = getDrawnLayers(view);
      expect(getTileNames(layers)).toEqual({dem: [], flat: PARTS});
      await getDrawnTiles(view, props);
      const parts = getDrawnLayers(view);
      expect(getTileNames(parts)).toEqual({dem: [], flat: [], parts: PARTS});
      expect(parts.map(({id}) => id)).toEqual(layers.map(({id}) => id));
    });

    test('the parts stay while the view moves, and keep their meshes with other props', async () => {
      const view = getView(3);
      await getDrawnTiles(view, props);
      const layers = getDrawnLayers(view);
      const moved = getView(3, {longitude: 2});
      manager.activateViewport(moved);
      for (const layer of manager.getLayers()) layer.activateViewport(moved);
      manager.updateLayers();
      const next = getDrawnLayers(moved);
      expect(next).toHaveLength(4);
      expect(next.filter(layer => !layers.includes(layer)).map(({id}) => id)).toEqual([]);
      updateTerrain(view, {...props, sky: {'fog-ground-blend': 0.2}});
      const meshes = layers.map(layer => (layer.props as any).mesh);
      expect(getDrawnLayers(view).map(layer => meshes.indexOf((layer.props as any).mesh))).toEqual([0, 1, 2, 3]);
    });

    // A DEM tile stays while the view moves over thousands of its parts.
    test('the parts that a view left do not keep their meshes', async () => {
      const [view, farView] = [getView(5, {longitude: 20}), getView(5, {longitude: 90})];
      const getMeshes = async (viewport: Viewport) => {
        await getDrawnTiles(viewport, props);
        return getDrawnLayers(viewport).map(layer => (layer.props as any).mesh);
      };
      const meshes = await getMeshes(view);
      expect((await getMeshes(getView(5, {longitude: 20.1}))).map(mesh => meshes.indexOf(mesh))).toEqual([0, 1, 2, 3]);
      await getMeshes(farView);
      expect((await getMeshes(view)).map(mesh => meshes.indexOf(mesh))).toEqual([-1, -1, -1, -1]);
    });

    describe('a view that zooms to the next level', () => {
      const size = {width: 1024, height: 1024, longitude: 8, latitude: -4};

      /** Moves the view, and gives the layers that each frame draws until the updates end. */
      async function getFrames(viewport: Viewport): Promise<Layer[][]> {
        manager.activateViewport(viewport);
        for (const layer of manager.getLayers()) layer.activateViewport(viewport);
        const frames: Layer[][] = [];
        while (manager.needsUpdate()) {
          manager.updateLayers();
          frames.push(getDrawnLayers(viewport));
          await Promise.resolve();
        }
        return frames;
      }

      /** The tiles that have the tiles `names`, one level lower. */
      const getParents = (names: string[]) =>
        [...new Set(names.map(name => {
          const [z, x, y] = name.split('/').map(Number);
          return `${z - 1}/${x >> 1}/${y >> 1}`;
        }))].sort();

      test('replaces some parts in each frame, from its center outward', async () => {
        await getDrawnTiles(getView(3.5, size), props);
        const shownLayers = getDrawnLayers(getView(3.5, size));
        const frames = await getFrames(getView(3.51, size));
        const names = frames.map(layers => getTileNames(layers).parts!);
        const smaller = names.map(parts => parts.filter(name => name.startsWith('4/')));
        expect(smaller.map(getParents)).toEqual([
          ['3/4/4'],
          ['3/4/3', '3/4/4'],
          ['3/3/4', '3/4/3', '3/4/4'],
          PARTS
        ]);
        frames.forEach((layers, frame) => {
          // The surface has no hole, and no part two times.
          expect(smaller[frame]).toHaveLength(4 * (frame + 1));
          const larger = names[frame].filter(name => !name.startsWith('4/'));
          expect([...larger, ...getParents(smaller[frame])].sort()).toEqual(PARTS);
          // A part that waits keeps its layer, and with it its texture.
          expect(layers.filter(layer => shownLayers.includes(layer))).toHaveLength(3 - frame);
        });
      });

      // With tiles of 256 pixels, a part first has the size of its DEM tile, and a larger texture.
      test.each([
        [512, 1.5, 1.51],
        [256, 0.4, 0.51]
      ])('replaces some whole DEM tiles of %i pixels in each frame', async (tileSize, from, to) => {
        const options = {...props, tileSize};
        tileset = new Tileset2D({getTileData: async ({index}: any) => getTileData(index), ...options} as any);
        expect(await getDrawnTiles(getView(from), options)).toEqual({dem: DEM_TILES, flat: []});
        const shownLayers = getDrawnLayers(getView(from));
        const frames = await getFrames(getView(to, {longitude: 8, latitude: -4}));
        expect(frames).toHaveLength(4);
        frames.forEach((layers, frame) => {
          const {dem, flat, parts} = getTileNames(layers);
          expect(flat).toEqual([]);
          expect(parts).toHaveLength(frame + 1);
          expect([...dem, ...(tileSize === 256 ? parts! : getParents(parts!))].sort()).toEqual(DEM_TILES);
          expect(layers.filter(layer => shownLayers.includes(layer))).toHaveLength(3 - frame);
        });
      });

      test('replaces some flat tiles in each frame', async () => {
        getTileData = () => null;
        await getDrawnTiles(getView(3.5, size), props);
        const frames = await getFrames(getView(3.51, size));
        expect(frames.map(layers => getTileNames(layers).flat.length)).toEqual([7, 10, 13, 16]);
      });

      test.each([
        ['jumps by two levels', 3, 5, {}],
        ['zooms out', 4, 3, {}],
        ['also moves away from its tiles', 3.4, 3.6, {longitude: 140}]
      ])('draws its new tiles at once when it %s', async (_name, from, to, move) => {
        await getDrawnTiles(getView(from, size), props);
        const frames = await getFrames(getView(to, {...size, ...move}));
        const levels = getDrawnLayers(getView(to, {...size, ...move})).map(({props: {tile}}: any) => tile.index.z);
        expect(new Set(levels)).toEqual(new Set([Math.round(to)]));
        expect(frames[0]).toHaveLength(levels.length);
      });
    });

    test('each of two views has its own parts', async () => {
      const main = getView(1);
      const other = getView(3, {id: 'other'});
      manager.finalize();
      const deck = {getViewports: () => [main, other], _addDefaultEffect: () => {}};
      manager = new LayerManager(new NullDevice({}), {viewport: main, deck} as any);
      expect(await getDrawnTiles(main, props)).toEqual({dem: DEM_TILES, flat: []});
      expect(getTileNames(getDrawnLayers(other))).toEqual({dem: [], flat: [], parts: PARTS});
    });

    test('a globe draws all parts that its view selects', async () => {
      const view = new GlobeViewport({width: 1024, height: 768, longitude: 0, latitude: 0, zoom: 2});
      const {parts} = await getDrawnTiles(view, props);
      // The corners of the view are at latitudes of 32 degrees, the edge of the globe is above 68 degrees.
      expect(parts).toEqual([
        '2/1/0', '2/1/1', '2/1/2', '2/1/3', '2/2/0', '2/2/1', '2/2/2', '2/2/3'
      ]);
    });

    test('a view draws a part where only its skirt shows, beside flat ground', async () => {
      getTileData = (index: TileIndex) => (index.y < 2 ** (index.z - 1) ? demOf(4, () => 2500) : null);
      const options = {maxZoom: 11};
      tileset = new Tileset2D({getTileData: async ({index}: any) => getTileData(index), ...options} as any);
      const size = {width: 512, height: 512};
      const view = getView(13, {...size, longitude: 0.01, latitude: -0.01, pitch: 55});
      const {flat, parts} = await getDrawnTiles(view, options);
      expect(flat).toContain('13/4096/4096');
      const [, edge] = view.project([0.01, 0, 0]);
      const [, top] = view.project([0.01, 0, 2500]);
      expect(edge).toBeGreaterThan(0);
      expect(top).toBeLessThan(0);
      expect(parts).toContain('13/4096/4095');
    });

    test('a pitched view draws the parts of high ground in front of its flat ground', async () => {
      getTileData = () => demOf(4, () => 6000);
      // The ground at sea level starts at the bottom of the view just north of the edge of a tile.
      const view = getView(11, {pitch: 60, latitude: 46.165, width: 512, height: 512});
      updateTerrain(view, props);
      const {flat} = getTileNames(getDrawnLayers(view));
      const {parts} = await getDrawnTiles(view, props);
      const isInView = ({x, y, z}: TileIndex) =>
        Array.from({length: 81}, (_, index) => [(index % 9) / 8, Math.floor(index / 9) / 8]).some(([u, v]) => {
          const size = 512 / 2 ** z;
          const [longitude, latitude] = view.unprojectFlat([(x + u) * size, 512 - (y + v) * size]);
          const [left, top] = view.project([longitude, latitude, 6000]);
          return left > 0 && left < 512 && top > 0 && top < 512;
        });
      const [centerX, centerY] = [1024, 727];
      const expected: string[] = [];
      for (let x = centerX - 6; x <= centerX + 6; x++) {
        for (let y = centerY - 6; y <= centerY + 6; y++) {
          if (isInView({x, y, z: 11})) expected.push(`11/${x}/${y}`);
        }
      }
      expect(expected.filter(name => !flat.includes(name)).length).toBeGreaterThan(0);
      expect(expected.filter(name => !parts!.includes(name))).toEqual([]);
    });
  });
});
