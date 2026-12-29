// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import type {SpriteAtlas} from '../src/sprite';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

function area(properties: Record<string, unknown> = {}): any {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0]
        ]
      ]
    },
    properties: {layerName: 'areas', ...properties}
  };
}

function fill(id: string, paint = {}, layout = {}, filter?: unknown[]): any {
  return {
    id,
    type: 'fill',
    source: 'tiles',
    'source-layer': 'areas',
    ...(filter ? {filter} : {}),
    paint: {'fill-color': '#ff0000', ...paint},
    layout
  };
}

const SPRITES: SpriteAtlas[] = [
  {
    id: 'default',
    image: {name: 'default image'} as any,
    mapping: {dots: {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1}}
  },
  {
    id: 'base',
    image: {name: 'base image'} as any,
    mapping: {hatched: {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1}}
  }
];

/** The sublayers of one tile, flattened. */
function render(layers: any[], features: any[], zoom = 12, mode: 'map' | 'globe' = 'map'): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    spriteAtlases: SPRITES,
    styleDefinition: {version: 8, sources: SOURCES, layers} as any
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({id: 'test-tiles-tile', data: features, tile: {index: {x: 0, y: 0, z: 12}}})
    .flat(Infinity)
    .filter(Boolean);
}

const SORT_KEY = {'fill-sort-key': ['get', 'key']};

describe('fill-sort-key', () => {
  test('draws fills in ascending key order, ties in tile order, on a map and a globe', () => {
    const features = [area({key: 2}), area({key: 1}), area({key: 2}), area({key: -1})];
    for (const mode of ['map', 'globe'] as const) {
      const [layer] = render([fill('areas', {}, SORT_KEY)], features, 12, mode);
      expect(layer.props.data).toEqual([features[3], features[1], features[0], features[2]]);
    }
  });

  test('draws the antialiasing outline from the same sorted features as the fill', () => {
    const features = [area({key: 5}), area({key: 0.5}), area({key: -3})];
    const sorted = [features[2], features[1], features[0]];
    for (const paint of [{}, {'fill-outline-color': '#0000ff'}]) {
      const layers = render([fill('areas', paint, SORT_KEY)], features);
      expect(layers).toHaveLength(1);
      // One sublayer draws both: deck.gl draws its fills, then its outlines, each in data order.
      expect(layers[0].props.filled).toBe(true);
      expect(layers[0].props.stroked).toBe(true);
      expect(layers[0].props.data).toEqual(sorted);
    }
  });

  test('keeps tile order without a key, or with a constant one', () => {
    const features = [area({key: 2}), area({key: 1})];
    expect(render([fill('areas')], features)[0].props.data).toEqual(features);
    const constant = render([fill('areas', {}, {'fill-sort-key': 3})], features)[0];
    expect(constant.props.data).toEqual(features);
  });

  test('reuses the sorted features across zoom steps, and sorts again when the key changes', () => {
    const features = [area({key: 2}), area({key: 1})];
    const layers = [fill('areas', {}, {...SORT_KEY})];
    const data = render(layers, features, 12)[0].props.data;
    expect(data).toEqual([features[1], features[0]]);
    expect(render(layers, features, 12.25)[0].props.data).toBe(data);
    layers[0].layout['fill-sort-key'] = ['-', 0, ['get', 'key']];
    expect(render(layers, features, 12.25)[0].props.data).toEqual(features);
  });

  test('sorts each style layer of a batch within its own part', () => {
    const features = [
      area({kind: 'a', key: 2}),
      area({kind: 'b', key: 2}),
      area({kind: 'a', key: 1}),
      area({kind: 'b', key: 1})
    ];
    // Fills without an outline share a sublayer (see `getBatchKey`).
    const paint = {'fill-antialias': false};
    const layers = render(
      [
        fill('a', paint, SORT_KEY, ['==', ['get', 'kind'], 'a']),
        fill('b', paint, SORT_KEY, ['==', ['get', 'kind'], 'b'])
      ],
      features
    );
    expect(layers).toHaveLength(1);
    expect(layers[0].props.data).toEqual([features[2], features[0], features[3], features[1]]);
  });

  test('keeps the key order of patterned fills across sprites, a sublayer per run', () => {
    const features = [
      area({image: 'dots', key: 3}),
      area({image: 'base:hatched', key: 2}),
      area({image: 'dots', key: 1})
    ];
    const layers = render([fill('areas', {'fill-pattern': ['get', 'image']}, SORT_KEY)], features);
    expect(new Set(layers.map(layer => layer.id)).size).toBe(6);
    // The fills of all runs, then their outlines.
    expect(layers.map(layer => layer.props.filled)).toEqual([true, true, true, false, false, false]);
    for (const runs of [layers.slice(0, 3), layers.slice(3)]) {
      expect(
        runs.map(layer => layer.props.data.map((feature: any) => feature.properties.key))
      ).toEqual([[1], [2], [3]]);
      expect(runs.map(layer => layer.props.fillPatternAtlas)).toEqual([
        SPRITES[0].image,
        SPRITES[1].image,
        SPRITES[0].image
      ]);
    }
  });
});
