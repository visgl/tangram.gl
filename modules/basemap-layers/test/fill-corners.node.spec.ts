// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index';
import {roundPolygonCorners} from '../src/rounded-corners';

/**
 * `fill-rounded-corner-distance`: which features a fill draws, and the zoom that gives the distance.
 * `rounded-corners.node.spec.ts` tests the shape of the corners.
 */

/** At the equator, where the side of a tile is 2,446 meters. */
const TILE = {x: 0, y: 8192, z: 14};
const SQUARE = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9], [0.1, 0.1]];
const HOLE = [[0.4, 0.4], [0.4, 0.6], [0.6, 0.6], [0.6, 0.4], [0.4, 0.4]];

const createFeature = (type: string, coordinates: unknown, properties = {}): any => ({
  type: 'Feature',
  id: 1,
  geometry: {type, coordinates},
  properties: {layerName: 'areas', ...properties}
});

function createFill(id: string, paint: Record<string, unknown>, layout = {}): any {
  return {id, type: 'fill', source: 'tiles', 'source-layer': 'areas', paint, layout};
}

type RenderOptions = {
  zoom?: number;
  tile?: typeof TILE;
  source?: Record<string, unknown>;
};

/** The sublayers of one tile of a map. */
function render(
  layers: any[],
  features: any[],
  {zoom = 14, tile = TILE, source = {}}: RenderOptions = {}
): any[] {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    styleDefinition: {
      version: 8,
      sources: {
        tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt'], ...source}
      },
      layers
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({
      id: 'test-tiles-tile',
      data: features,
      tile: {index: tile},
      coordinateSystem: 'cartesian'
    })
    .flat(Infinity)
    .filter(Boolean);
}

const round = (rings: number[][][], distance: number, tile = TILE) =>
  roundPolygonCorners(rings, {distance, tile, isLngLat: false});

const DISTANCE = 'fill-rounded-corner-distance';

describe('a fill layer with a rounded corner distance', () => {
  test('draws polygons and holes with arcs, and keeps the features of the tile', () => {
    const features = [
      createFeature('Polygon', [SQUARE, HOLE]),
      createFeature('MultiPolygon', [[SQUARE], [HOLE]]),
      createFeature('LineString', SQUARE)
    ];
    const before = structuredClone(features);
    const [layer] = render([createFill('areas', {[DISTANCE]: 100})], features);
    const {data} = layer.props;
    expect(features).toEqual(before);
    expect(data[0].geometry.coordinates).toEqual(round([SQUARE, HOLE], 100));
    // An arc of 90 degrees has 4 vertices.
    expect(data[0].geometry.coordinates.map((ring: number[][]) => ring.length)).toEqual([17, 17]);
    expect(data[1].geometry.coordinates).toEqual([round([SQUARE], 100), round([HOLE], 100)]);
    expect(data[2]).toBe(features[2]);
    expect(data.map(({id, properties}: any) => ({id, properties}))).toEqual(
      features.map(({id, properties}) => ({id, properties}))
    );
  });

  test.each([undefined, 0, -5])('draws the features of the tile with the distance %s', distance => {
    const features = [createFeature('Polygon', [SQUARE])];
    const paint = distance === undefined ? {} : {[DISTANCE]: distance};
    const [layer] = render([createFill('areas', paint)], features);
    expect(layer.props.data[0]).toBe(features[0]);
  });

  test('rounds the features in the order of their keys', () => {
    const features = [2, 1].map(key => createFeature('Polygon', [SQUARE], {key}));
    const [layer] = render(
      [createFill('areas', {[DISTANCE]: 100}, {'fill-sort-key': ['get', 'key']})],
      features
    );
    expect(layer.props.data.map((feature: any) => feature.properties.key)).toEqual([1, 2]);
    expect(layer.props.data[0].geometry.coordinates[0]).toHaveLength(17);
  });

  test('gives each style layer its own distance', () => {
    const features = [createFeature('Polygon', [SQUARE])];
    const layers = render(
      [
        createFill('sharp', {}),
        createFill('small', {[DISTANCE]: 50}),
        createFill('large', {[DISTANCE]: 100})
      ],
      features
    );
    const drawn = layers.flatMap(layer => layer.props.data);
    expect(drawn.map(feature => feature.geometry.coordinates)).toEqual([
      [SQUARE],
      round([SQUARE], 50),
      round([SQUARE], 100)
    ]);
  });

  test('reuses the rounded features while the distance is the same', () => {
    const features = [createFeature('Polygon', [SQUARE])];
    const layer = createFill('areas', {[DISTANCE]: ['step', ['zoom'], 50, 16, 100]});
    const getData = (zoom: number) =>
      render([layer], features, {zoom, source: {maxzoom: 14}})[0].props.data;
    const data = getData(14);
    expect(getData(14.75)).toBe(data);
    expect(getData(15.5)).toBe(data);
    expect(getData(16)).not.toBe(data);
    // Another distance in the same style layer.
    layer.paint = {[DISTANCE]: 80};
    expect(getData(14)[0].geometry.coordinates).toEqual(round([SQUARE], 80));
  });

  test('rounds the same features again for another tile', () => {
    const features = [createFeature('Polygon', [SQUARE])];
    const layer = createFill('areas', {[DISTANCE]: 20});
    const getShape = (tile: typeof TILE) =>
      render([layer], features, {tile})[0].props.data.map((feature: any) => feature.geometry.coordinates);
    const north = {...TILE, y: 2000};
    expect(getShape(TILE)).toEqual([round([SQUARE], 20)]);
    expect(getShape(north)).toEqual([round([SQUARE], 20, north)]);
    expect(round([SQUARE], 20, north)).not.toEqual(round([SQUARE], 20));
  });

  test('reads the distance past zoom 22 for a source without a last zoom', () => {
    const layer = createFill('areas', {[DISTANCE]: ['step', ['zoom'], 0, 23, 1]});
    const tile = {x: 0, y: 2 ** 21, z: 22};
    const features = [createFeature('Polygon', [SQUARE])];
    const getShape = (zoom: number) =>
      render([layer], features, {zoom, tile})[0].props.data[0].geometry.coordinates;
    expect(getShape(22.5)).toEqual([SQUARE]);
    expect(getShape(23.5)).toEqual(round([SQUARE], 1, tile));
  });

  test.each([
    {name: 'the tile, and not the view', zoom: 14.75, z: 14, source: {}, expected: 14},
    {name: 'a parent tile that is still shown', zoom: 16, z: 14, source: {}, expected: 14},
    {name: 'the view past the last zoom of the source', zoom: 16.75, z: 14, source: {maxzoom: 14}, expected: 16},
    {name: 'a tile that is deeper than the view', zoom: 13.5, z: 14, source: {maxzoom: 14}, expected: 14},
    {name: 'tiles of 256 pixels', zoom: 16.75, z: 14, source: {maxzoom: 14, tileSize: 256}, expected: 17}
  ])('reads the distance at the zoom of $name', ({zoom, z, source, expected}) => {
    const tile = {...TILE, z};
    const layer = createFill('areas', {
      [DISTANCE]: ['interpolate', ['linear'], ['zoom'], 10, 0, 20, 200]
    });
    const [{props}] = render([layer], [createFeature('Polygon', [SQUARE])], {zoom, tile, source});
    const getShape = (at: number) => round([SQUARE], (at - 10) * 20, tile);
    expect(getShape(expected)).not.toEqual(getShape(expected - 1));
    expect(getShape(expected)).not.toEqual(getShape(expected + 1));
    expect(props.data[0].geometry.coordinates).toEqual(getShape(expected));
  });
});
