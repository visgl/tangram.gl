// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {latest, validateStyleMin} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test} from 'vitest';
import {
  BasemapSourceSchema,
  BasemapStyleSchema,
  ResolvedBasemapStyleSchema
} from '../src/map-style-schema';
import {resolveBasemapStyle} from '../src/style-resolver';

const reference = latest as any;

/** Values of each JSON type, and of each value type of the specification. */
const VALUES: unknown[] = [
  null,
  true,
  false,
  -1,
  0,
  0.5,
  1,
  8,
  24,
  300,
  '',
  'text',
  '#ff0000',
  'https://example.com/{z}/{x}/{y}',
  'https://example.com/{fontstack}/{range}.pbf',
  'source_vector',
  'source_raster',
  'source_raster_dem',
  'source_geojson',
  [],
  ['text'],
  ['Open Sans'],
  ['https://example.com/{z}/{x}/{y}'],
  ['#ff0000', '#00ff00'],
  [1],
  [1, 2],
  [0, 0, 1, 1],
  [1, 2, 3, 4],
  [[0, 1], [1, 1], [1, 0], [0, 0]],
  ['top', [0, 1]],
  [{id: 'default', url: 'https://example.com/sprite'}],
  {},
  {key: 'text'},
  {key: null},
  {key: {default: 1}},
  {duration: 300, delay: 0},
  {source: 'dem'},
  {type: 'globe'},
  {type: 'FeatureCollection', features: []},
  {stops: [[0, 1], [10, 2]]},
  {stops: [[0, '#ff0000'], [10, '#00ff00']]},
  ['==', 'key', 1],
  ['==', ['get', 'key'], 1],
  ['has', 'key'],
  ['literal', true],
  ['literal', [1, 2]],
  ['global-state', 'key'],
  ['get', 'key'],
  ['image', 'icon'],
  ['format', 'text', {}],
  ['interpolate', ['linear'], ['zoom'], 0, 1, 10, 2],
  ['interpolate', ['linear'], ['zoom'], 0, '#ff0000', 10, '#00ff00'],
  ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#00ff00'],
  ['interpolate', ['linear'], ['heatmap-density'], 0, '#ff0000', 1, '#00ff00'],
  ['interpolate', ['linear'], ['elevation'], 0, '#ff0000', 1, '#00ff00']
];

/** The values of `VALUES` and the enumerated values of a property. */
function getValues({values}: {values?: unknown}): unknown[] {
  const listed = Array.isArray(values) ? values : Object.keys(values ?? {});
  return [...VALUES, ...listed];
}

const SOURCES: Record<string, any> = {
  source_vector: {type: 'vector', tiles: ['https://example.com/{z}/{x}/{y}']},
  source_raster: {type: 'raster', tiles: ['https://example.com/{z}/{x}/{y}']},
  source_raster_dem: {
    type: 'raster-dem',
    encoding: 'custom',
    tiles: ['https://example.com/{z}/{x}/{y}']
  },
  source_geojson: {
    type: 'geojson',
    lineMetrics: true,
    data: {type: 'FeatureCollection', features: []}
  },
  source_video: {
    type: 'video',
    urls: ['https://example.com/video.mp4'],
    coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]]
  },
  source_image: {
    type: 'image',
    url: 'https://example.com/image.png',
    coordinates: [[0, 1], [1, 1], [1, 0], [0, 0]]
  }
};

function getSourceId(layerType: string): string | undefined {
  switch (layerType) {
    case 'background':
      return undefined;
    case 'line':
      // `line-gradient` needs a source with `lineMetrics`.
      return 'source_geojson';
    case 'raster':
      return 'source_raster';
    case 'hillshade':
    case 'color-relief':
      return 'source_raster_dem';
    default:
      return 'source_vector';
  }
}

function createLayer(type: string): any {
  const source = getSourceId(type);
  return {
    id: 'layer',
    type,
    ...(source && {source}),
    ...(source === 'source_vector' && {'source-layer': 'features'})
  };
}

/** One style for each property of the specification and each value. */
function* getStyles(): Generator<{name: string; value: unknown; style: any}> {
  const base = {version: 8, glyphs: 'https://example.com/{fontstack}/{range}.pbf', layers: []};
  const dem = SOURCES.source_raster_dem;
  for (const [name, property] of Object.entries<any>(reference.$root)) {
    for (const value of getValues(property)) {
      yield {name, value, style: {...base, sources: {dem}, [name]: value}};
    }
  }
  for (const [group, source] of Object.entries(SOURCES)) {
    for (const [name, property] of Object.entries<any>(reference[group])) {
      for (const value of getValues(property)) {
        const sources = {source: {...source, [name === '*' ? 'custom' : name]: value}};
        yield {name: `${group}.${name}`, value, style: {...base, sources}};
      }
    }
  }
  for (const type of Object.keys(reference.layer.type.values)) {
    const layer = createLayer(type);
    for (const [name, property] of Object.entries<any>(reference.layer)) {
      for (const value of getValues(property)) {
        yield {
          name: `${type}.${name}`,
          value,
          style: {...base, sources: SOURCES, layers: [{...layer, [name]: value}]}
        };
      }
    }
    for (const group of ['layout', 'paint']) {
      for (const [name, property] of Object.entries<any>(reference[`${group}_${type}`])) {
        for (const value of getValues(property)) {
          yield {
            name: `${type}.${group}.${name}`,
            value,
            style: {...base, sources: SOURCES, layers: [{...layer, [group]: {[name]: value}}]}
          };
        }
      }
    }
  }
}

describe('style schemas', () => {
  test('accept each valid value of each property of the specification', () => {
    const rejected = new Set<string>();
    const accepted = new Set<string>();
    const names = new Set<string>();
    for (const {name, value, style} of getStyles()) {
      names.add(name);
      let isValid = false;
      try {
        isValid = validateStyleMin(style).length === 0;
      } catch {
        // The validator cannot read some values that are not valid.
      }
      if (!isValid) {
        continue;
      }
      accepted.add(name);
      if (
        !BasemapStyleSchema.safeParse(style).success ||
        !ResolvedBasemapStyleSchema.safeParse(style).success ||
        !Object.values(style.sources).every(source => BasemapSourceSchema.safeParse(source).success)
      ) {
        rejected.add(`${name}: ${JSON.stringify(value)}`);
      }
    }
    expect([...rejected]).toEqual([]);
    // Each property had at least one valid value. The validator permits no other properties in a
    // `raster-dem` source.
    expect([...names].filter(name => !accepted.has(name))).toEqual(['source_raster_dem.*']);
  });

  test('keep a filter that is a boolean and metadata of each JSON type', async () => {
    for (const metadata of [null, true, 1, 'text', ['text'], {key: 'text'}]) {
      for (const filter of [true, false]) {
        const layer = {id: 'layer', type: 'background', filter, metadata};
        const style = await resolveBasemapStyle({version: 8, metadata, sources: {}, layers: [layer]});
        expect(style.metadata).toEqual(metadata);
        expect(style.layers).toEqual([layer]);
      }
    }
  });

  test('reject a filter that is not an array and not a boolean', () => {
    for (const filter of [null, 1, 'text', {}]) {
      const style = {version: 8, sources: {}, layers: [{id: 'layer', type: 'background', filter}]};
      expect(BasemapStyleSchema.safeParse(style).success).toBe(false);
    }
  });
});
