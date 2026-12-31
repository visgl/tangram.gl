// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The tile worker task (see `TileTask`): it must select the same features, in the same order and
 * with the same geometry and properties, as the main-thread decode and filters.
 */

/* eslint-disable import/no-extraneous-dependencies */
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {parse} from '@loaders.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {beforeAll, describe, expect, test, vi} from 'vitest';
import {
  flattenFillPolygons,
  getFeatureFillPolygons,
  getFillPolygonData,
  getTileFillPolygons,
  triangulateFillPolygons
} from '../src/fill-triangles';
import {getFillCornerDistance, roundFillCorners} from '../src/fill-corners';
import {bindStyleGlobalState} from '../src/style-expression';
import {querySourceFeaturesInTiles} from '../src/source-features';
import {TileFeatures} from '../src/tile-features';
import {getTileFilterKey, TileFilters} from '../src/tile-filter';
import {getFilterPropertyKeys, processTileTask, TileTask, type TileTaskInput} from '../src/tile-task';
import {GEOMETRY_TYPES} from '../src/tile-decode';
import {readTaskTile} from '../src/tile-task-decode';
import {getTileTaskGroups, VectorTileLoader} from '../src/tile-task-loader';
import * as fillWorker from '../src/fill-worker';

const FIXTURES = join(__dirname, 'reference-render/fixtures');
const STYLES = join(FIXTURES, 'styles');

type FixtureTile = {name: string; index: {x: number; y: number; z: number}; bytes: ArrayBuffer};
type FixtureStyle = {name: string; layers: any[]; sourceLayers: string[]; tiles: FixtureTile[]};

function findFiles(directory: string, extension: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return findFiles(path, extension);
    }
    return path.endsWith(extension) ? [path] : [];
  });
}

function loadTiles(directory: string, extension: string): FixtureTile[] {
  return findFiles(directory, extension).map(path => {
    const [z, x, y] = relative(directory, path).replace(extension, '').split('/').map(Number);
    const bytes = readFileSync(path);
    return {
      name: `${z}/${x}/${y}`,
      index: {x, y, z},
      bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    };
  });
}

function loadStyle(name: string, path: string, sourceId: string, tiles: FixtureTile[]): FixtureStyle {
  const style = JSON.parse(readFileSync(path, 'utf8'));
  const layers = style.layers.filter((layer: any) => layer.source === sourceId);
  const sourceLayers = [...new Set<string>(layers.map((layer: any) => layer['source-layer']))].sort();
  return {name, layers, sourceLayers, tiles};
}

/** The `mvt` options that `MVTLoader` gets for a tile of the basemap (see `TileBytesLoader`). */
function getDecodeOptions(tile: FixtureTile, sourceLayers: string[]) {
  return {
    ...MVTLoader.options.mvt,
    shape: 'geojson-table',
    coordinates: 'local',
    tileIndex: tile.index,
    layers: sourceLayers
  } as any;
}

/** The features of a tile as the main thread decodes them, with the basemap's options. */
async function decodeOnMainThread(tile: FixtureTile, sourceLayers: string[]): Promise<any[]> {
  const table = (await parse(tile.bytes.slice(0), MVTLoader, {
    mvt: getDecodeOptions(tile, sourceLayers),
    core: {worker: false}
  } as any)) as {features: any[]};
  return table.features;
}

/** The content that the tile worker gives a tile, through a structured clone as a worker does. */
function loadWithTask(
  tile: FixtureTile,
  style: FixtureStyle,
  getCornerDistance?: (styleLayer: any) => number
): TileFeatures {
  const mvt = getDecodeOptions(tile, style.sourceLayers);
  const zooms = [tile.index.z, tile.index.z + 1, tile.index.z + 2];
  const input: TileTaskInput = {
    bytes: tile.bytes.slice(0),
    mvt,
    // As `loadTileWithTask` does: without the style layers that do not draw at these zooms.
    groups: getTileTaskGroups(style.layers, zooms, getCornerDistance),
    zooms
  };
  const result = structuredClone(TileTask.process(structuredClone(input)));
  if ('error' in result) {
    throw new Error(result.error);
  }
  return new TileFeatures(tile.bytes.slice(0), mvt, result);
}

function isDrawnAtZoom(styleLayer: any, zoom: number): boolean {
  return (styleLayer.minzoom ?? 0) <= zoom && zoom < (styleLayer.maxzoom ?? Infinity);
}

/** A JSON text of features that keeps `-0`, `undefined` and the key order. */
function serialize(features: unknown[]): string {
  return JSON.stringify(features, (_, value) =>
    Object.is(value, -0) ? '-0' : value === undefined ? 'undefined' : value
  );
}

/** The zooms at which a tile of `tileZoom` draws, with the tile layer's zoom offset. */
function getDrawZooms(tileZoom: number): number[] {
  return [tileZoom + 0.5, tileZoom + 1, tileZoom + 1.75];
}

const fixtureStyles: FixtureStyle[] = [];

beforeAll(() => {
  const openMapTiles = loadTiles(
    join(FIXTURES, 'tiles.openfreemap.org/planet/20261004_113936_pt'),
    '.pbf'
  );
  const carto = loadTiles(
    join(FIXTURES, 'tiles-a.basemaps.cartocdn.com/vectortiles/carto.streets/v1'),
    '.mvt'
  );
  for (const name of ['ofm-liberty', 'ofm-positron', 'ofm-dark']) {
    fixtureStyles.push(loadStyle(name, join(STYLES, `${name}.json`), 'openmaptiles', openMapTiles));
  }
  fixtureStyles.push(
    loadStyle('osm-liberty', join(__dirname, 'fixtures/style/osm-liberty.json'), 'openmaptiles', openMapTiles)
  );
  fixtureStyles.push(loadStyle('carto-positron', join(STYLES, 'carto-positron.json'), 'carto', carto));
});

describe('TileTask on the fixture tiles and styles', () => {
  test('runs filters that read the geometry as the main thread', async () => {
    const [{tiles, sourceLayers}] = fixtureStyles;
    let selected = 0;
    let rejected = 0;
    for (const tile of tiles) {
      const {x, y, z} = tile.index;
      const toLngLat = (u: number, v: number) => [
        ((x + u) / 2 ** z) * 360 - 180,
        (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + v)) / 2 ** z))) * 180) / Math.PI
      ];
      const ring = [[0.1, 0.1], [0.6, 0.1], [0.6, 0.6], [0.1, 0.6], [0.1, 0.1]];
      const area = {type: 'Polygon', coordinates: [ring.map(([u, v]) => toLngLat(u, v))]};
      const layers = sourceLayers.flatMap(sourceLayer =>
        [['within', area], ['<', ['distance', area], 100]].map((filter, index) => ({
          id: `${sourceLayer}-${index}`,
          type: 'line',
          'source-layer': sourceLayer,
          filter
        }))
      );
      const content = loadWithTask(tile, {name: 'geometry', layers, sourceLayers, tiles});
      const features = await decodeOnMainThread(tile, sourceLayers);
      const pass = new TileFilters().createTilePass(features, {index: tile.index});
      for (const layer of layers) {
        const expected = pass.filter(layer as any, z);
        const key = getTileFilterKey(layer as any, JSON.stringify(layer.filter))!;
        const actual = content.getSelection(key, z);
        expect(serialize(actual!)).toBe(serialize(expected));
        selected += expected.length;
        rejected += features.filter(f => f.properties.layerName === layer['source-layer']).length - expected.length;
      }
    }
    expect(selected).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThan(100);
  });

  test('selects the same features, in the same order, as the main thread', async () => {
    let compared = 0;
    let selected = 0;
    for (const style of fixtureStyles) {
      for (const tile of style.tiles) {
        const features = await decodeOnMainThread(tile, style.sourceLayers);
        const content = loadWithTask(tile, style);
        expect(content.featureCount).toBe(features.length);
        for (const zoom of getDrawZooms(tile.index.z)) {
          const expectedPass = new TileFilters().createTilePass(features);
          const pass = new TileFilters().createTilePass(content);
          for (const styleLayer of style.layers) {
            // The renderer filters only the style layers that draw at the zoom.
            if (!isDrawnAtZoom(styleLayer, zoom)) {
              continue;
            }
            const expected = expectedPass.filter(styleLayer, zoom);
            const actual = pass.filter(styleLayer, zoom);
            // The same features in the same order, with the same geometry, properties and ids,
            // and the same keys in the same order. (Faster than a deep `toEqual` of all lists.)
            expect(serialize(actual), `${style.name} ${styleLayer.id} ${tile.name} z${zoom}`).toBe(
              serialize(expected)
            );
            compared++;
            selected += actual.length;
          }
        }
        // No style filter needed a decode of the tile on the main thread.
        expect((content as any).all, `${style.name} ${tile.name}`).toBeNull();
      }
    }
    expect(compared).toBeGreaterThan(10000);
    expect(selected).toBeGreaterThan(100000);
  });

  test('gives a feature one object for all style layers and renders', () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({name}) => name === '14/8529/5974') ?? style.tiles[style.tiles.length - 1];
    const content = loadWithTask(tile, style);
    const zoom = tile.index.z + 1;
    const first = new TileFilters().createTilePass(content);
    const objects = new Map<string, unknown>();
    for (const styleLayer of style.layers) {
      for (const feature of first.filter(styleLayer, zoom)) {
        const key = JSON.stringify([feature.id, feature.properties, feature.geometry.coordinates[0]]);
        const object = objects.get(key);
        if (object) {
          expect(feature).toBe(object);
        }
        objects.set(key, feature);
      }
    }
    // Another generation of the tile layers gets the same arrays.
    const second = new TileFilters().createTilePass(content);
    for (const styleLayer of style.layers) {
      expect(second.filter(styleLayer, zoom)).toBe(first.filter(styleLayer, zoom));
    }
  });

  test('decodes all features from the kept bytes, with the objects made before', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-positron')!;
    const tile = style.tiles[style.tiles.length - 1];
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const content = loadWithTask(tile, style);
    const styleLayer = style.layers.find(layer => layer.type === 'line' && layer.filter);
    const drawn = new TileFilters().createTilePass(content).filter(styleLayer, tile.index.z + 1);
    expect(drawn.length).toBeGreaterThan(0);
    const all = content.getAll();
    expect(all).toEqual(features);
    for (const feature of drawn) {
      expect(all).toContain(feature);
    }
    expect(content.getAll()).toBe(all);
  });

  test('triangulates the fills that the fill layers draw, as the main thread does', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    let checked = 0;
    for (const tile of style.tiles) {
      const features = await decodeOnMainThread(tile, style.sourceLayers);
      const content = loadWithTask(tile, style);
      const zoom = tile.index.z + 1;
      const expectedPass = new TileFilters().createTilePass(features);
      const pass = new TileFilters().createTilePass(content);
      for (const styleLayer of style.layers.filter(layer => layer.type === 'fill' && isDrawnAtZoom(layer, zoom))) {
        // The polygon rows of `GeoJsonLayer`: one for each polygon of a feature.
        const rows = pass
          .filter(styleLayer, zoom)
          .flatMap(feature => getFeatureFillPolygons(feature).map(coordinates => ({geometry: {coordinates}})));
        if (rows.length === 0) continue;
        const data = getFillPolygonData(rows);
        expect(data, `${styleLayer.id} ${tile.name}`).not.toBeNull();
        // The triangles of the main-thread polygons of the same features.
        const expected = triangulateFillPolygons(
          flattenFillPolygons(getTileFillPolygons(expectedPass.filter(styleLayer, zoom), null))
        );
        expect(Array.from(data!.attributes.indices).length).toBe(expected.indices.length);
        expect(data!.attributes.getPolygon.value).toEqual(expected.positions);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});

describe('fill-rounded-corner-distance in TileTask', () => {
  const PROPERTY = 'fill-rounded-corner-distance';
  const SOURCE = {type: 'vector', maxzoom: 14} as any;
  /** The rows that a fill sublayer draws: one for each polygon. */
  const getRows = (features: any[]) =>
    features.flatMap(feature =>
      getFeatureFillPolygons(feature).map(coordinates => ({geometry: {coordinates}}))
    );
  const getStyle = (distance: unknown): FixtureStyle => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    return {
      ...style,
      layers: style.layers.map(layer =>
        layer.type === 'fill'
          ? {...layer, maxzoom: undefined, paint: {...layer.paint, [PROPERTY]: distance}}
          : layer
      )
    };
  };

  test('makes the arcs and the triangles that the main thread makes', async () => {
    const style = getStyle(['interpolate', ['linear'], ['zoom'], 0, 20000, 14, 3]);
    let checked = 0;
    let added = 0;
    for (const tile of style.tiles) {
      const {z} = tile.index;
      const zoom = z + 0.5;
      const content = loadWithTask(tile, style, layer => getFillCornerDistance(layer, z, zoom, SOURCE));
      const expectedPass = new TileFilters().createTilePass(
        await decodeOnMainThread(tile, style.sourceLayers)
      );
      const pass = new TileFilters().createTilePass(content);
      const props = {tile: {index: tile.index}, coordinateSystem: 'cartesian'};
      for (const layer of style.layers) {
        if (layer.type !== 'fill' || !isDrawnAtZoom(layer, zoom)) continue;
        const sharp = expectedPass.filter(layer, zoom);
        const expected = roundFillCorners(sharp, layer, zoom, SOURCE, props);
        const actual = roundFillCorners(pass.filter(layer, zoom), layer, zoom, SOURCE, props);
        // The flat positions of the worker have 0 for -0, as those of the triangles.
        expect(JSON.stringify(actual), `${layer.id} ${tile.name}`).toBe(JSON.stringify(expected));
        if (getRows(actual).length === 0) continue;
        const triangles = triangulateFillPolygons(flattenFillPolygons(getTileFillPolygons(expected, null)));
        const data = getFillPolygonData(getRows(actual))!;
        expect(data, `${layer.id} ${tile.name}`).not.toBeNull();
        expect(data.attributes.getPolygon.value).toEqual(triangles.positions);
        const {indices, indexStarts, vertexStarts} = triangles;
        const rebased = vertexStarts.slice(0, -1).reduce<number[]>((list, start, polygon) => {
          for (const index of indices.subarray(indexStarts[polygon], indexStarts[polygon + 1])) {
            list.push(index + start);
          }
          return list;
        }, []);
        expect(Array.from(data.attributes.indices)).toEqual(rebased);
        // The worker makes no triangles that this fill does not draw.
        const sharpRows = getRows(pass.filter(layer, zoom));
        expect(sharpRows.filter(row => getFillPolygonData([row]))).toEqual([]);
        added += triangles.positions.length - flattenFillPolygons(getTileFillPolygons(sharp, null)).positions.length;
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(20);
    expect(added).toBeGreaterThan(10000);
  });

  test('leaves other distances and other coordinates to the main thread', () => {
    const style = getStyle(3);
    const tile = {...style.tiles.find(({index}) => index.z === 14)!};
    const {z} = tile.index;
    const content = loadWithTask(tile, style, layer => getFillCornerDistance(layer, z, z, SOURCE));
    const layer = style.layers.find(({id}) => id === 'building');
    const features = new TileFilters().createTilePass(content).filter(layer, z);
    expect(features.length).toBeGreaterThan(0);
    const getData = (distance: number, coordinateSystem = 'cartesian') => {
      const other = {...layer, paint: {[PROPERTY]: distance}};
      const rounded = roundFillCorners(features, other, z, SOURCE, {
        tile: {index: tile.index},
        coordinateSystem
      });
      expect(rounded).not.toBe(features);
      return getFillPolygonData(getRows(rounded));
    };
    expect(getData(3)).not.toBeNull();
    expect(getData(4)).toBeNull();
    expect(getData(3, 'lnglat')).toBeNull();
    // The same features in a tile of another size.
    tile.index = {...tile.index, y: 100};
    expect(getData(3)).toBeNull();
  });

  test('does not change the messages of a style without the property', () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const zooms = [14, 15];
    const groups = getTileTaskGroups(style.layers, zooms, layer => getFillCornerDistance(layer, 14, 14, SOURCE));
    expect(groups).toEqual(getTileTaskGroups(style.layers, zooms));
    expect(groups.some(group => 'cornerDistances' in group)).toBe(false);
    const tile = style.tiles.find(({index}) => index.z === 14)!;
    const mvt = getDecodeOptions(tile, style.sourceLayers);
    expect(processTileTask({bytes: tile.bytes.slice(0), mvt, groups, zooms})).not.toHaveProperty('corners');
  });

  test('prepares the fills of the same filter that draw at a later zoom', () => {
    const [rounded, sharp, line] = [
      {id: 'rounded', type: 'fill', paint: {[PROPERTY]: 5}},
      {id: 'sharp', type: 'fill', paint: {}},
      {id: 'line', type: 'line'}
    ].map(layer => ({...layer, 'source-layer': 'building'})) as any[];
    const later = {minzoom: 20};
    const getDistance = (layer: any) => getFillCornerDistance(layer, 14, 14, SOURCE);
    const getGroups = (...layers: any[]) =>
      getTileTaskGroups(layers, [14, 15], getDistance).map(({fill, cornerDistances}) => ({fill, cornerDistances}));
    expect(getGroups(rounded, {...sharp, ...later})).toEqual([{fill: true, cornerDistances: [5]}]);
    expect(getGroups({...rounded, ...later}, sharp)).toEqual([{fill: true, cornerDistances: [5]}]);
    // As before for fills without the property, and for a filter that nothing draws yet.
    expect(getGroups(line, {...sharp, ...later})).toEqual([{fill: false, cornerDistances: undefined}]);
    expect(getGroups({...rounded, ...later})).toEqual([]);
  });

  test('sends each distance of a filter once', () => {
    const layers = [0, 5, 7, 5].map((distance, index) => ({
      id: `${index}`,
      type: 'fill',
      'source-layer': 'building',
      paint: {[PROPERTY]: distance}
    })) as any[];
    const getDistance = (layer: any) => getFillCornerDistance(layer, 14, 14, SOURCE);
    expect(getTileTaskGroups(layers, [14], getDistance)).toMatchObject([
      {fill: true, cornerDistances: [5, 7]}
    ]);
    expect(getTileTaskGroups(layers.slice(1), [14], getDistance)).toMatchObject([
      {fill: false, cornerDistances: [5, 7]}
    ]);
  });
});

describe('VectorTileLoader', () => {
  test('gives the features of the fixture tiles as the main thread decodes them', async () => {
    // The tile worker, through a structured clone as a worker does.
    const run = vi.fn(async (getInput: () => TileTaskInput) =>
      structuredClone(TileTask.process(structuredClone(getInput())))
    );
    const getPool = vi.spyOn(fillWorker, 'getTileTaskPool').mockReturnValue({run});
    let compared = 0;
    let tiles = 0;
    try {
      for (const style of fixtureStyles) {
        for (const tile of style.tiles) {
          const {features} = (await parse(tile.bytes.slice(0), VectorTileLoader as any, {
            mvt: getDecodeOptions(tile, style.sourceLayers)
          } as any)) as {features: any[]};
          expect(run).toHaveBeenCalledTimes(++tiles);
          // The same features in the same order, with the same keys in the same order.
          expect(serialize(features), `${style.name} ${tile.name}`).toBe(
            serialize(await decodeOnMainThread(tile, style.sourceLayers))
          );
          compared += features.length;
        }
      }
    } finally {
      getPool.mockRestore();
    }
    expect(compared).toBeGreaterThan(10000);
  });
});

describe('readTaskTile', () => {
  test('reads all features of the fixture tiles as the MVT decoder does', async () => {
    let checked = 0;
    for (const style of fixtureStyles) {
      for (const tile of style.tiles) {
        const features = await decodeOnMainThread(tile, style.sourceLayers);
        for (const mvt of [
          getDecodeOptions(tile, style.sourceLayers),
          // All layers, in the order of the tile, with the source layer name.
          {...getDecodeOptions(tile, style.sourceLayers), layers: undefined, sourceLayer: true}
        ]) {
          const expected =
            mvt.layers === undefined
              ? ((await parse(tile.bytes.slice(0), MVTLoader, {mvt, core: {worker: false}} as any)) as any)
                  .features
              : features;
          const read = readTaskTile(tile.bytes.slice(0), mvt)!;
          expect(read, `${style.name} ${tile.name}`).not.toBeNull();
          const actual = read.features.map(({type: _type, ...feature}, index) => {
            const {id, properties, sourceLayer} = feature;
            const result: any = {type: 'Feature', geometry: read.getGeometry(index), properties};
            if (id !== undefined) result.id = id;
            if (sourceLayer !== undefined) result.sourceLayer = sourceLayer;
            return result;
          });
          expect(serialize(actual), `${style.name} ${tile.name}`).toBe(serialize(expected));
          // The same geometry without nested arrays: lengths depth first, then the positions.
          const lengths: number[] = [];
          const positions: number[] = [];
          const types = read.features.map((_, index) => read.writeGeometry(index, lengths, positions));
          const expectedLengths: number[] = [];
          const expectedPositions: number[] = [];
          const flatten = (value: any): void => {
            if (typeof value[0] === 'number') {
              expectedPositions.push(value[0], value[1]);
              return;
            }
            expectedLengths.push(value.length);
            value.forEach(flatten);
          };
          for (const {geometry} of expected) {
            if (geometry.type === 'Point') {
              expectedPositions.push(...geometry.coordinates);
            } else {
              flatten(geometry.coordinates);
            }
          }
          expect(types.map(type => GEOMETRY_TYPES[type])).toEqual(expected.map(({geometry}: any) => geometry.type));
          expect(lengths).toEqual(expectedLengths);
          expect(positions).toEqual(expectedPositions);
          checked += actual.length;
        }
      }
    }
    expect(checked).toBeGreaterThan(10000);
  });

  test('reads only the keys that the filters read, and writes all properties', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const keys = getFilterPropertyKeys(getTileTaskGroups(style.layers));
    expect(keys).not.toBeNull();
    expect(keys!.has('class')).toBe(true);
    for (const tile of style.tiles) {
      const expected = await decodeOnMainThread(tile, style.sourceLayers);
      const read = readTaskTile(tile.bytes.slice(0), getDecodeOptions(tile, style.sourceLayers), keys)!;
      read.features.forEach((feature, index) => {
        const all = expected[index].properties;
        // The filters read the same values.
        for (const key of [...keys!, 'layerName']) {
          expect(feature.properties[key]).toBe(all[key]);
        }
        const pairs: number[] = [];
        read.writeProperties(index, pairs);
        const {keys: keyTable, values} = read.getTables();
        const properties: Record<string, unknown> = {};
        for (let i = 0; i < pairs.length; i += 2) {
          properties[keyTable[pairs[i]]] = values[pairs[i + 1]];
        }
        expect(serialize([properties])).toBe(serialize([all]));
      });
    }
  });

  test('reads all properties for a filter that can read any key', () => {
    const group = (filter: unknown) => ({key: JSON.stringify(filter), filter, fill: false});
    expect(getFilterPropertyKeys([group(['==', 'class', 'a']), group(['has', 'b'])])).toEqual(
      new Set(['==', 'class', 'a', 'has', 'b'])
    );
    expect(getFilterPropertyKeys([group(['==', ['get', 'class'], 'a'])])).toEqual(new Set(['==', 'get', 'class', 'a']));
    expect(getFilterPropertyKeys([group(['==', ['get', ['concat', 'na', 'me']], 'a'])])).toBeNull();
    expect(getFilterPropertyKeys([group(['has', ['global-state', 'key']])])).toBeNull();
    expect(getFilterPropertyKeys([group(['==', ['get', 'class', ['properties']], 'a'])])).toBeNull();
    expect(getFilterPropertyKeys([group(undefined)])).toEqual(new Set());
  });

  test('leaves other coordinates and data that it does not read to the decoder', () => {
    const tile = fixtureStyles[0].tiles[0];
    const mvt = getDecodeOptions(tile, fixtureStyles[0].sourceLayers);
    expect(readTaskTile(tile.bytes.slice(0), {...mvt, coordinates: 'wgs84'})).toBeNull();
    expect(() => readTaskTile(new Uint8Array([0x1a, 0xff, 0xff, 0xff]).buffer, mvt)).toThrow();
    expect(readTaskTile(new ArrayBuffer(0), mvt)!.features).toEqual([]);
  });
});

describe('TileTask filters that the worker did not run', () => {
  test('filters all features on the main thread, with the objects made before', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles[style.tiles.length - 1];
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const content = loadWithTask(tile, style);
    const zoom = tile.index.z + 1;
    const road = style.layers.find(layer => layer['source-layer'] === 'transportation' && layer.filter);
    const drawn = new TileFilters().createTilePass(content).filter(road, zoom);
    // A new style changes the filter after the tile loaded.
    const changed = {...road, filter: ['has', 'class']};
    const expected = new TileFilters().createTilePass(features).filter(changed, zoom);
    const actual = new TileFilters().createTilePass(content).filter(changed, zoom);
    expect(actual).toEqual(expected);
    expect(actual.length).toBeGreaterThan(drawn.length);
    for (const feature of drawn) {
      expect(actual).toContain(feature);
    }
  });

  test('runs a filter that reads the zoom at the zooms of the tile, and others here', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({index}) => index.z >= 12)!;
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const zoomLayer = {
      id: 'zoom-roads',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      filter: ['all', ['==', ['get', 'class'], 'minor'], ['>=', ['zoom'], tile.index.z + 1]]
    };
    const content = loadWithTask(tile, {...style, layers: [...style.layers, zoomLayer]});
    for (const zoom of [tile.index.z + 0.5, tile.index.z + 1.5, tile.index.z + 4.5]) {
      const expected = new TileFilters().createTilePass(features).filter(zoomLayer as any, zoom);
      expect(new TileFilters().createTilePass(content).filter(zoomLayer as any, zoom)).toEqual(expected);
    }
    // The zoom 4 levels up was filtered on the main thread.
    expect((content as any).all).not.toBeNull();
  });

  test('a filter of true selects all features, and false none, in the worker and here', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles[style.tiles.length - 1];
    const zoom = tile.index.z + 1;
    const createLayer = (filter?: boolean) => ({
      id: 'roads',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      ...(filter !== undefined && {filter})
    });
    const layers = [createLayer(true), createLayer(false)];
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const roads = new TileFilters().createTilePass(features).filter(createLayer(), zoom);
    expect(roads.length).toBeGreaterThan(0);
    const inWorker = loadWithTask(tile, {...style, layers});
    // The worker did not run these filters: the style changed after the tile loaded.
    const changed = loadWithTask(tile, {...style, layers: []});
    for (const content of [inWorker, changed]) {
      const pass = new TileFilters().createTilePass(content);
      expect(pass.filter(layers[0], zoom)).toEqual(roads);
      expect(pass.filter(layers[1], zoom)).toEqual([]);
      expect((content as any).all === null).toBe(content === inWorker);
    }
  });

  test('adds the filters of later zooms from a second worker task', async () => {
    for (const style of fixtureStyles) {
      const tile = style.tiles[style.tiles.length - 1];
      const mvt = getDecodeOptions(tile, style.sourceLayers);
      const features = await decodeOnMainThread(tile, style.sourceLayers);
      const {z} = tile.index;
      const runTask = (zooms: number[], skippedKeys: ReadonlySet<string> = new Set()) => {
        const groups = getTileTaskGroups(style.layers, zooms).filter(({key}) => !skippedKeys.has(key));
        return structuredClone(
          TileTask.process(structuredClone({bytes: tile.bytes.slice(0), mvt, groups, zooms}))
        ) as any;
      };
      const loadZooms = vi.fn(async (zooms: number[], skippedKeys: ReadonlySet<string>) =>
        runTask(zooms, skippedKeys)
      );
      const content = new TileFeatures(tile.bytes.slice(0), mvt, runTask([z, z + 1]), {
        loadZooms,
        maxZoom: z + 1
      });
      const compare = (zoom: number) => {
        const pass = new TileFilters().createTilePass(content);
        const expected = new TileFilters().createTilePass(features);
        for (const layer of style.layers.filter((layer: any) => isDrawnAtZoom(layer, zoom))) {
          const drawn = pass.filter(layer, zoom);
          expect(serialize(drawn), `${style.name} ${layer.id}`).toBe(serialize(expected.filter(layer, zoom)));
        }
      };
      compare(z + 0.5);
      content.prepareForZoom(z + 0.5);
      expect(loadZooms).not.toHaveBeenCalled();
      content.prepareForZoom(z + 1);
      expect(loadZooms).toHaveBeenCalledTimes(1);
      expect(loadZooms.mock.calls[0][0]).toEqual([z + 2, z + 3]);
      await Promise.resolve();
      await Promise.resolve();
      compare(z + 2.5);
      compare(z + 3.5);
      expect((content as any).all, 'no decode on the main thread').toBeNull();

      // A feature keeps one object in all selections, also after the main thread decodes the tile.
      const made = (content as any).parts.flatMap(({result, objects}: any) =>
        objects.map((object: unknown, local: number) => [result.features.indices[local], object])
      ).filter(([, object]: any) => object);
      const byIndex = new Map(made);
      for (const [index, object] of made) expect(byIndex.get(index)).toBe(object);
      const all = content.getAll();
      for (const [index, object] of made) expect(all[index]).toBe(object);
    }
  });

  test('ignores the second worker task when the main thread decoded the tile first', async () => {
    const style = fixtureStyles[0];
    const tile = style.tiles[0];
    const content = loadWithTask(tile, style);
    const mvt = getDecodeOptions(tile, style.sourceLayers);
    const result = (content as any).parts[0].result;
    let resolveTask!: (value: any) => void;
    const loadZooms = vi.fn(
      (_zooms: number[], _skippedKeys: ReadonlySet<string>, _signal: AbortSignal) =>
        new Promise<any>(resolve => (resolveTask = resolve))
    );
    const next = new TileFeatures(tile.bytes.slice(0), mvt, result, {loadZooms, maxZoom: 1});
    next.prepareForZoom(5);
    const signal = loadZooms.mock.calls[0][2];
    expect(signal.aborted).toBe(false);
    next.getAll();
    expect(signal.aborted, 'the worker task is cancelled').toBe(true);
    resolveTask(result);
    await Promise.resolve();
    expect((next as any).parts).toHaveLength(1);
    next.prepareForZoom(9);
    expect(loadZooms).toHaveBeenCalledTimes(1);
  });

  test('leaves the style layers that do not draw at the tile zooms to the main thread', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({index}) => index.z >= 12)!;
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const late = {
      id: 'late-roads',
      type: 'line',
      source: 'openmaptiles',
      'source-layer': 'transportation',
      minzoom: tile.index.z + 3,
      filter: ['has', 'class']
    };
    const zooms = [tile.index.z, tile.index.z + 1, tile.index.z + 2];
    expect(getTileTaskGroups([late], zooms)).toEqual([]);
    expect(getTileTaskGroups([{...late, minzoom: tile.index.z + 2.5}], zooms)).toHaveLength(1);
    expect(getTileTaskGroups([{...late, minzoom: undefined, maxzoom: tile.index.z}], zooms)).toEqual([]);
    const content = loadWithTask(tile, {...style, layers: [...style.layers, late]});
    const zoom = tile.index.z + 3.5;
    const expected = new TileFilters().createTilePass(features).filter(late as any, zoom);
    expect(expected.length).toBeGreaterThan(0);
    expect(new TileFilters().createTilePass(content).filter(late as any, zoom)).toEqual(expected);
    expect((content as any).all).not.toBeNull();
  });

  test('runs filters that read the global state with the state bound to them', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({index}) => index.z >= 12)!;
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const stateLayer = (id: string, roadClass: string) => {
      const layer = {
        id,
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['==', ['get', 'class'], ['global-state', 'roadClass']]
      };
      bindStyleGlobalState(layer.filter, {roadClass});
      return layer;
    };
    const layers = [stateLayer('minor', 'minor'), stateLayer('primary', 'primary')];
    const content = loadWithTask(tile, {...style, layers: [...style.layers, ...layers]});
    for (const layer of layers) {
      const expected = new TileFilters().createTilePass(features).filter(layer as any, tile.index.z + 1);
      expect(expected.length).toBeGreaterThan(0);
      expect(new TileFilters().createTilePass(content).filter(layer as any, tile.index.z + 1)).toEqual(expected);
    }
    expect((content as any).all).toBeNull();
  });

  test('leaves a filter to the main thread when JSON cannot keep its global state', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({index}) => index.z >= 12)!;
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const stateLayer = (id: string, globalState: Record<string, unknown>) => {
      const layer = {
        id,
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        // JSON makes `NaN`, `Infinity` and `-Infinity` null; `["to-string", null]` is "".
        filter: ['==', ['to-string', ['global-state', 'value']], '']
      };
      bindStyleGlobalState(layer.filter, globalState);
      return layer;
    };
    const layers = [
      stateLayer('nan', {value: Number.NaN}),
      stateLayer('infinity', {value: Number.POSITIVE_INFINITY})
    ];
    const zooms = [tile.index.z, tile.index.z + 1, tile.index.z + 2];
    expect(getTileTaskGroups(layers as any[], zooms)).toEqual([]);
    const content = loadWithTask(tile, {...style, layers: [...style.layers, ...layers]});
    for (const layer of layers) {
      const expected = new TileFilters().createTilePass(features).filter(layer as any, tile.index.z + 1);
      expect(expected).toEqual([]);
      expect(new TileFilters().createTilePass(content).filter(layer as any, tile.index.z + 1)).toEqual(expected);
    }
    // A state that JSON keeps is still sent to the worker.
    expect(getTileTaskGroups([stateLayer('null', {value: null})] as any[], zooms)).toHaveLength(1);
    expect(getTileTaskGroups([stateLayer('array', {value: ['minor']})] as any[], zooms)).toHaveLength(1);
  });

  test('leaves a filter to the main thread when its global state has custom JSON output', () => {
    const stateLayer = (id: string, value: unknown) => {
      const layer = {
        id,
        type: 'line',
        source: 'openmaptiles',
        'source-layer': 'transportation',
        filter: ['==', ['typeof', ['global-state', 'value']], 'null']
      };
      bindStyleGlobalState(layer.filter, {value});
      return layer;
    };
    class List extends Array<string> {}
    const layers = [
      // JSON calls `toJSON`, so the worker would read `{value: null}`.
      stateLayer('own-to-json', Object.assign(['minor'], {toJSON: () => null})),
      stateLayer('nested-to-json', [Object.assign(['minor'], {toJSON: () => null})]),
      stateLayer('subclass', List.from(['minor'])),
      // JSON makes the hole null.
      stateLayer('sparse', ['minor', , 'major'])
    ];
    for (const layer of layers) {
      expect(getTileTaskGroups([layer] as any[], [12]), layer.id).toEqual([]);
    }
  });
});

describe('TileTask results', () => {
  test('are typed arrays and tables that a worker can transfer or clone', () => {
    const style = fixtureStyles[0];
    const tile = style.tiles[0];
    const result = processTileTask({
      bytes: tile.bytes.slice(0),
      mvt: getDecodeOptions(tile, style.sourceLayers),
      groups: getTileTaskGroups(style.layers),
      zooms: [tile.index.z]
    });
    if ('error' in result) throw new Error(result.error);
    expect(result.features.positions).toBeInstanceOf(Float64Array);
    expect(result.features.keys.every(key => typeof key === 'string')).toBe(true);
    expect(() => structuredClone(result)).not.toThrow();
  });

  test('report a tile that the decoder cannot read', () => {
    const result = TileTask.process({
      bytes: new Uint8Array([0x1a, 0xff, 0xff, 0xff]).buffer,
      mvt: {coordinates: 'local', layerProperty: 'layerName'},
      groups: [],
      zooms: [0]
    });
    expect('error' in result).toBe(true);
  });
});

describe('querySourceFeaturesInTiles', () => {
  test('reads the tiles that the tile worker decoded as the arrays of the main thread', async () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const tile = style.tiles.find(({index}) => index.z >= 12)!;
    const features = await decodeOnMainThread(tile, style.sourceLayers);
    const content = loadWithTask(tile, style);
    const source = {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}.pbf']} as any;
    const options = {sourceLayer: 'transportation', filter: ['==', ['get', 'class'], 'minor']};
    const expected = querySourceFeaturesInTiles(
      [{index: tile.index, contentReady: true, content: features}], 'openmaptiles', source, options
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(
      querySourceFeaturesInTiles([{index: tile.index, contentReady: true, content}], 'openmaptiles', source, options)
    ).toEqual(expected);
  });
});
