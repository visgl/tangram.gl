// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {readFileSync, readdirSync, statSync} from 'node:fs';
import {join, relative} from 'node:path';
import {parse} from '@loaders.gl/core';
import {MVTLoader} from '@loaders.gl/tiles/mvt';
import {beforeAll, describe, expect, test, vi} from 'vitest';
import {filterFeatures} from '../src/mapbox-style';
import {bindStyleGlobalState} from '../src/style-expression';
import {TileFilters} from '../src/tile-filter';

// Count the filter evaluations of the style-spec package.
const evaluations = vi.hoisted(() => ({count: 0}));
vi.mock('@maplibre/maplibre-gl-style-spec', async importOriginal => {
  const original = await importOriginal<typeof import('@maplibre/maplibre-gl-style-spec')>();
  return {
    ...original,
    featureFilter: (...args: Parameters<typeof original.featureFilter>) => {
      const compiled = original.featureFilter(...args);
      return {
        ...compiled,
        filter: (...filterArgs: Parameters<typeof compiled.filter>) => {
          evaluations.count++;
          return compiled.filter(...filterArgs);
        }
      };
    }
  };
});

const FIXTURES = join(__dirname, 'reference-render/fixtures');
const STYLES = join(FIXTURES, 'styles');

type FixtureTile = {name: string; zoom: number; features: any[]};
type FixtureStyle = {name: string; layers: any[]; tiles: FixtureTile[]};

function findFiles(directory: string, extension: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      return findFiles(path, extension);
    }
    return path.endsWith(extension) ? [path] : [];
  });
}

/** Decodes the fixture tiles in `directory` as the vector tilesets do. */
async function loadTiles(directory: string, extension: string): Promise<FixtureTile[]> {
  return Promise.all(
    findFiles(directory, extension).map(async path => {
      const [z, x, y] = relative(directory, path).replace(extension, '').split('/').map(Number);
      const bytes = readFileSync(path);
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const {features} = (await parse(buffer, MVTLoader, {
        mvt: {shape: 'geojson-table', coordinates: 'local', tileIndex: {x, y, z}}
      })) as {features: any[]};
      return {name: `${z}/${x}/${y}`, zoom: z, features};
    })
  );
}

function loadStyleLayers(path: string, sourceId: string): any[] {
  const style = JSON.parse(readFileSync(path, 'utf8'));
  return style.layers.filter((layer: any) => layer.source === sourceId);
}

/** The features of a style layer as the filter path before `TileFilterPass` selected them. */
function filterOneByOne(features: any[], styleLayer: any, zoom: number): any[] {
  const sourceLayer = styleLayer['source-layer'];
  const sourceFeatures = sourceLayer
    ? features.filter(feature => feature.properties?.layerName === sourceLayer)
    : features;
  return styleLayer.filter
    ? filterFeatures({
        features: sourceFeatures,
        filter: styleLayer.filter,
        globalProperties: {zoom: Math.floor(zoom)}
      })
    : sourceFeatures;
}

/** The zooms at which a tile of `tileZoom` draws, with the tile layer's zoom offset. */
function getDrawZooms(tileZoom: number): number[] {
  return [tileZoom + 0.5, tileZoom + 1, tileZoom + 1.75];
}

const fixtureStyles: FixtureStyle[] = [];

beforeAll(async () => {
  const openMapTiles = await loadTiles(
    join(FIXTURES, 'tiles.openfreemap.org/planet/20261004_113936_pt'),
    '.pbf'
  );
  const carto = await loadTiles(
    join(FIXTURES, 'tiles-a.basemaps.cartocdn.com/vectortiles/carto.streets/v1'),
    '.mvt'
  );
  for (const name of ['ofm-liberty', 'ofm-positron', 'ofm-dark']) {
    fixtureStyles.push({
      name,
      layers: loadStyleLayers(join(STYLES, `${name}.json`), 'openmaptiles'),
      tiles: openMapTiles
    });
  }
  fixtureStyles.push({
    name: 'osm-liberty',
    layers: loadStyleLayers(join(__dirname, 'fixtures/style/osm-liberty.json'), 'openmaptiles'),
    tiles: openMapTiles
  });
  fixtureStyles.push({
    name: 'carto-positron',
    layers: loadStyleLayers(join(STYLES, 'carto-positron.json'), 'carto'),
    tiles: carto
  });
});

describe('TileFilterPass on the fixture tiles and styles', () => {
  test('selects the same features in the same order as one filter at a time', () => {
    let compared = 0;
    let selected = 0;
    for (const style of fixtureStyles) {
      for (const tile of style.tiles) {
        for (const zoom of getDrawZooms(tile.zoom)) {
          const pass = new TileFilters().createTilePass(tile.features);
          for (const styleLayer of style.layers) {
            const expected = filterOneByOne(tile.features, styleLayer, zoom);
            const actual = pass.filter(styleLayer, zoom);
            if (actual.length !== expected.length || actual.some((f, i) => f !== expected[i])) {
              throw new Error(`${style.name} ${styleLayer.id} ${tile.name} z${zoom}: not the same`);
            }
            compared++;
            selected += actual.length;
          }
        }
      }
    }
    // The fixtures cover many style layers and features.
    expect(compared).toBeGreaterThan(10000);
    expect(selected).toBeGreaterThan(100000);
  });

  test('evaluates the filters fewer times', () => {
    const style = fixtureStyles.find(({name}) => name === 'ofm-liberty')!;
    const counts = {oneByOne: 0, pass: 0};
    for (const tile of style.tiles) {
      const zoom = tile.zoom + 0.5;
      evaluations.count = 0;
      for (const styleLayer of style.layers) {
        filterOneByOne(tile.features, styleLayer, zoom);
      }
      counts.oneByOne += evaluations.count;

      evaluations.count = 0;
      const pass = new TileFilters().createTilePass(tile.features);
      for (const styleLayer of style.layers) {
        pass.filter(styleLayer, zoom);
      }
      counts.pass += evaluations.count;
    }
    expect(counts.oneByOne).toBeGreaterThan(100000);
    expect(counts.pass).toBeLessThan(counts.oneByOne / 10);
  });
});

/** A feature of one source layer. */
function feature(geometryType: string, properties: Record<string, unknown>) {
  return {
    type: 'Feature',
    geometry: {type: geometryType, coordinates: []},
    properties: {layerName: 'roads', ...properties}
  };
}

const ROADS: any[] = [
  feature('LineString', {class: 'primary', ramp: 1}),
  feature('MultiLineString', {class: 'primary', ramp: '1'}),
  feature('LineString', {class: 'secondary', ramp: true}),
  feature('Polygon', {class: 'primary'}),
  feature('Point', {class: 1}),
  feature('LineString', {class: '1', brunnel: 'bridge'}),
  feature('MultiPolygon', {class: 'secondary', brunnel: 'tunnel'}),
  feature('LineString', {}),
  {type: 'Feature', geometry: {type: 'LineString', coordinates: []}}
];

/** Filters with conditions (see `StyleFilterCondition`), and filters that have none. */
const FILTERS: unknown[] = [
  ['==', 'class', 'primary'],
  ['==', 'class', 1],
  ['==', 'ramp', 1],
  ['==', 'ramp', true],
  ['==', '$type', 'LineString'],
  ['==', '$type', 'Polygon'],
  ['in', 'class', 'primary', 'secondary'],
  ['in', 'class', 'secondary', 'primary', 'secondary'],
  ['in', 'class'],
  ['in', '$type', 'Point', 'Polygon'],
  ['all', ['==', '$type', 'LineString'], ['in', 'class', 'primary', '1']],
  ['!=', 'class', 'primary'],
  ['!in', 'class', 'primary'],
  ['any', ['==', 'class', 'primary'], ['==', 'brunnel', 'tunnel']],
  ['==', ['get', 'class'], 'primary'],
  ['==', 'primary', ['get', 'class']],
  ['==', ['get', 'class'], 1],
  ['==', ['get', 'ramp'], 1],
  ['==', ['geometry-type'], 'Polygon'],
  ['==', ['geometry-type'], 'MultiPolygon'],
  ['==', ['get', 'class'], ['get', 'class']],
  ['in', ['get', 'class'], ['literal', ['primary', 1]]],
  ['in', ['geometry-type'], ['literal', ['Point', 'Polygon']]],
  ['match', ['get', 'class'], ['primary', 'secondary'], true, false],
  ['match', ['get', 'class'], 'primary', false, 'secondary', true, false],
  ['match', ['get', 'class'], 'primary', ['==', ['get', 'ramp'], 1], false],
  ['match', ['get', 'class'], ['primary'], false, true],
  ['match', ['geometry-type'], ['LineString', 'MultiLineString'], true, false],
  ['match', ['to-string', ['get', 'class']], ['1'], true, false],
  [
    'all',
    ['==', ['get', 'class'], 'primary'],
    ['match', ['geometry-type'], ['LineString'], true, false],
    ['!=', ['get', 'ramp'], 1]
  ],
  ['any', ['==', ['get', 'class'], 'primary'], ['has', 'brunnel']],
  ['!', ['==', ['get', 'class'], 'primary']],
  ['all', ['has', 'brunnel'], ['==', ['get', 'brunnel'], 'tunnel']],
  ['>', ['get', 'ramp'], 0],
  ['==', ['get', 'class'], ['global-state', 'roadClass']],
  ['match', ['get', 'class'], [1, 2], true, false],
  ['not-an-operator', 1]
];

describe('TileFilterPass conditions', () => {
  test('select what the full filter selects', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const filter of FILTERS) {
      const styleLayer = {id: 'roads', type: 'line', 'source-layer': 'roads', filter};
      const pass = new TileFilters().createTilePass(ROADS);
      expect(pass.filter(styleLayer as any, 10), JSON.stringify(filter)).toEqual(
        filterOneByOne(ROADS, styleLayer, 10)
      );
    }
    vi.restoreAllMocks();
  });

  test('select what the full filter selects, with one pass for all filters', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pass = new TileFilters().createTilePass(ROADS);
    FILTERS.forEach((filter, index) => {
      const styleLayer = {id: `roads-${index}`, type: 'line', 'source-layer': 'roads', filter};
      expect(pass.filter(styleLayer as any, 10), JSON.stringify(filter)).toEqual(
        filterOneByOne(ROADS, styleLayer, 10)
      );
    });
    vi.restoreAllMocks();
  });

  test('skip the evaluation of features that do not meet them', () => {
    const pass = new TileFilters().createTilePass(ROADS);
    evaluations.count = 0;
    pass.filter({id: 'a', type: 'line', 'source-layer': 'roads', filter: ['==', 'class', 'primary']} as any, 10);
    expect(evaluations.count).toBe(3);
  });
});

describe('TileFilterPass shared results', () => {
  test('evaluate style layers with the same filter and source layer once', () => {
    const filter = ['==', ['geometry-type'], 'LineString'];
    const casing = {id: 'casing', type: 'line', 'source-layer': 'roads', filter};
    const line = {id: 'line', type: 'line', 'source-layer': 'roads', filter: [...filter]};
    const pass = new TileFilters().createTilePass(ROADS);
    evaluations.count = 0;
    const casingFeatures = pass.filter(casing as any, 10);
    const count = evaluations.count;
    const lineFeatures = pass.filter(line as any, 10);
    expect(evaluations.count).toBe(count);
    expect(lineFeatures).toEqual(casingFeatures);
    // Each style layer gets its own array.
    expect(lineFeatures).not.toBe(casingFeatures);
  });

  test('do not share filters that read the global state', () => {
    const filter = ['==', ['get', 'class'], ['global-state', 'roadClass']];
    const primary = {id: 'primary', type: 'line', 'source-layer': 'roads', filter};
    const secondary = {id: 'secondary', type: 'line', 'source-layer': 'roads', filter: [...filter]};
    bindStyleGlobalState(primary.filter, {roadClass: 'primary'});
    bindStyleGlobalState(secondary.filter, {roadClass: 'secondary'});
    const pass = new TileFilters().createTilePass(ROADS);
    expect(pass.filter(primary as any, 10)).toEqual([ROADS[0], ROADS[1], ROADS[3]]);
    expect(pass.filter(secondary as any, 10)).toEqual([ROADS[2], ROADS[6]]);
  });
});

describe('TileFilterPass cache', () => {
  const zoomFilter = ['all', ['==', ['get', 'class'], 'primary'], ['>=', ['zoom'], 11]];

  test('reuses a result in later renders', () => {
    const features = [...ROADS];
    const styleLayer = {id: 'a', type: 'line', 'source-layer': 'roads', filter: ['==', 'class', 'primary']};
    const first = new TileFilters().createTilePass(features).filter(styleLayer as any, 10.2);
    evaluations.count = 0;
    // A later render, a new generation of the tile layers and another zoom step.
    expect(new TileFilters().createTilePass(features).filter(styleLayer as any, 10.7)).toBe(first);
    expect(new TileFilters().createTilePass(features).filter(styleLayer as any, 12)).toBe(first);
    expect(evaluations.count).toBe(0);
  });

  test('filters again at another integer zoom when the filter reads the zoom', () => {
    const features = [...ROADS];
    const styleLayer = {id: 'a', type: 'line', 'source-layer': 'roads', filter: zoomFilter};
    const filters = new TileFilters();
    expect(filters.createTilePass(features).filter(styleLayer as any, 10.5)).toEqual([]);
    expect(filters.createTilePass(features).filter(styleLayer as any, 11.5)).toEqual([
      ROADS[0],
      ROADS[1],
      ROADS[3]
    ]);
  });

  test('drops a result on a style change', () => {
    const features = [...ROADS];
    const styleLayer = {id: 'a', type: 'line', 'source-layer': 'roads', filter: ['==', 'class', 'primary']};
    const first = new TileFilters().createTilePass(features).filter(styleLayer as any, 10);

    // A new style gives new style layer objects.
    const changed = {...styleLayer, filter: ['==', 'class', 'secondary']};
    evaluations.count = 0;
    expect(new TileFilters().createTilePass(features).filter(changed as any, 10)).toEqual([
      ROADS[2],
      ROADS[6]
    ]);
    expect(evaluations.count).toBeGreaterThan(0);

    // A filter edited in place.
    styleLayer.filter[2] = 'secondary';
    const edited = new TileFilters().createTilePass(features).filter(styleLayer as any, 10);
    expect(edited).not.toBe(first);
    expect(edited).toEqual([ROADS[2], ROADS[6]]);
  });

  test('filters content again when its length changes', () => {
    const features = [...ROADS];
    const styleLayer = {id: 'a', type: 'line', 'source-layer': 'roads', filter: ['==', 'class', 'primary']};
    const first = new TileFilters().createTilePass(features).filter(styleLayer as any, 10);
    // An `onTileLoad` callback can add features.
    const added = feature('LineString', {class: 'primary'});
    features.push(added);
    const second = new TileFilters().createTilePass(features).filter(styleLayer as any, 10);
    expect(second).toEqual([...first, added]);
  });

  test('reads properties edited before the pass', () => {
    const features = ROADS.map(road => ({...road, properties: {...road.properties}}));
    const pass = new TileFilters().createTilePass(features);
    const styleLayer = {id: 'a', type: 'line', 'source-layer': 'roads', filter: ['==', 'class', 'primary']};
    features[2].properties.class = 'primary';
    expect(pass.filter(styleLayer as any, 10)).toEqual([features[0], features[1], features[2], features[3]]);
  });
});
