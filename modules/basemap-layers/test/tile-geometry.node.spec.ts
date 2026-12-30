// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';
import {querySourceFeaturesInTiles} from '../src/source-features';
import {getCompiledStyleProperty} from '../src/style-expression';
import {TileFilters} from '../src/tile-filter';
import {bindTileGeometry, getTileGeometry, isReadingGeometry, setFeatureOrigin} from '../src/tile-geometry';

/** The west half of the northern hemisphere's eastern tile at zoom 1: 0 to 90E. */
const AREA = {type: 'Polygon', coordinates: [[[0, 0], [90, 0], [90, 80], [0, 80], [0, 0]]]};
const INDEX = {x: 1, y: 0, z: 1};
const createPoints = () =>
  [0.25, 0.75].map(x => ({
    type: 'Feature',
    properties: {layerName: 'places', x},
    geometry: {type: 'Point', coordinates: [x, 0.5]}
  }));
const LAYER: any = {
  id: 'places',
  type: 'circle',
  'source-layer': 'places',
  filter: ['within', AREA],
  paint: {'circle-radius': ['case', ['>', ['distance', AREA], 0], 1, 2]}
};
const names = (features: any[]) => features.map(({properties}) => properties.x);

describe('the geometry of within and distance', () => {
  test('is that of the tile, also in copies of the world', () => {
    for (const x of [1, 3, -1]) {
      const pass = new TileFilters().createTilePass(createPoints(), {index: {...INDEX, x}});
      expect(names(pass.filter(LAYER, 1))).toEqual([0.25]);
    }
  });

  test('is that of the tile for features in longitude and latitude', () => {
    const features = getTileFeaturesInLngLat(createPoints(), INDEX);
    const pass = new TileFilters().createTilePass(features, {index: INDEX});
    expect(names(pass.filter(LAYER, 1))).toEqual([0.25]);
  });

  test('is that of the whole feature for its copies, in paint without a filter', () => {
    const layer = {...LAYER, filter: undefined};
    const pass = new TileFilters().createTilePass(createPoints(), {index: INDEX});
    const radius = getCompiledStyleProperty(layer, 'circle-radius')!;
    const geometry = {type: 'Point', coordinates: [0, 0]};
    const copies = pass
      .filter(layer, 1)
      .map(feature => setFeatureOrigin(setFeatureOrigin({...feature, geometry}, feature), feature));
    expect(copies.map(feature => radius.evaluate(1, feature as any))).toEqual([2, 1]);
  });

  test('is read by the filter of a source query', () => {
    const tiles = [{index: INDEX, contentReady: true, content: createPoints()}];
    const source: any = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']};
    const options: any = {sourceLayer: 'places', filter: ['within', AREA]};
    expect(names(querySourceFeaturesInTiles(tiles, 'tiles', source, options))).toEqual([0.25]);
  });

  test('is read after a filter that does not read it, and by a filter edited in place', () => {
    const features = createPoints();
    const filter: any[] = ['has', 'x'];
    const layer = {...LAYER, filter, paint: {}};
    const pass = new TileFilters().createTilePass(features, {index: INDEX});
    expect(names(pass.filter(layer, 1))).toEqual([0.25, 0.75]);
    expect(names(pass.filter(LAYER, 1))).toEqual([0.25]);
    filter.splice(0, 2, 'within', AREA);
    const next = new TileFilters().createTilePass(features, {index: INDEX});
    expect(names(next.filter(layer, 1))).toEqual([0.25]);
  });

  test('does not change the features, which can be frozen', () => {
    const features = createPoints().map(feature => Object.freeze(feature));
    const pass = new TileFilters().createTilePass(features, {index: INDEX});
    expect(names(pass.filter(LAYER, 1))).toEqual([0.25]);
    expect(features.flatMap(Object.getOwnPropertySymbols)).toEqual([]);
  });

  test('follows a change of the features, and the tile of shared features', () => {
    const features = createPoints();
    const filter = (index: typeof INDEX) =>
      names(new TileFilters().createTilePass(features, {index}).filter(LAYER, 1));
    expect(filter({x: 0, y: 0, z: 1})).toEqual([]);
    expect(filter(INDEX)).toEqual([0.25]);
    features.push({...createPoints()[0], properties: {layerName: 'places', x: 0.3}});
    expect(filter(INDEX)).toEqual([0.25, 0.3]);
    const tiles = [{index: INDEX, contentReady: true, content: features}];
    const source: any = {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']};
    const query = () =>
      names(
        querySourceFeaturesInTiles(tiles, 'tiles', source, {
          sourceLayer: 'places',
          filter: ['within', AREA]
        } as any)
      );
    expect(query()).toEqual([0.25, 0.3]);
    features[0].geometry.coordinates[0] = 0.75;
    expect(query()).toEqual([0.3]);
  });

  test('is not given to the features of other style layers', () => {
    const features = createPoints();
    const pass = new TileFilters().createTilePass(features, {index: INDEX});
    pass.filter({...LAYER, filter: ['==', ['get', 'x'], 0.25], paint: {}}, 1);
    expect(features.map(getTileGeometry)).toEqual([undefined, undefined]);
  });

  test('has the winding of a vector tile, whatever that of the feature', () => {
    const outer = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]];
    const hole = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8], [0.2, 0.2]];
    const read = (rings: number[][][]) => {
      const feature: any = {geometry: {type: 'Polygon', coordinates: rings}};
      bindTileGeometry([feature], INDEX);
      return getTileGeometry(feature)!.getPoints();
    };
    const area = (ring: {x: number; y: number}[]) =>
      ring.slice(1).reduce((sum, p, i) => sum + ring[i].x * p.y - p.x * ring[i].y, 0);
    for (const rings of [[outer, hole], [[...outer].reverse(), hole]]) {
      const [a, b] = read(rings).map(area);
      expect(a).toBeGreaterThan(0);
      expect(b).toBeLessThan(0);
    }
  });

  test('is clamped as in MapLibre', () => {
    const feature: any = {geometry: {type: 'Point', coordinates: [2.25, -3]}};
    bindTileGeometry([feature], INDEX);
    expect(getTileGeometry(feature)!.getPoints()).toEqual([[{x: 16383, y: -16384}]]);
  });

  test('is found in nested expressions, and not in literals', () => {
    expect(isReadingGeometry(['format', 'a', {'font-scale': ['distance', AREA]}])).toBe(true);
    expect(isReadingGeometry(['match', ['get', 'a'], 'x', ['distance', AREA], 0])).toBe(true);
    expect(isReadingGeometry(['match', ['get', 'a'], ['distance', 'x'], 1, 0])).toBe(false);
    expect(isReadingGeometry(['match', ['get', 'a'], 'x', 1, ['distance', AREA]])).toBe(true);
    expect(isReadingGeometry(['literal', ['distance']])).toBe(false);
    // The first item in the array of a `semiliteral` is a value, not an operator.
    expect(isReadingGeometry(['semiliteral', ['literal', ['distance', AREA]]])).toBe(true);
    expect(isReadingGeometry(['semiliteral', ['distance', 1]])).toBe(false);
    expect(isReadingGeometry(['==', 'distance', 5])).toBe(false);
    expect(isReadingGeometry({property: 'kind', stops: [['distance', 10]]})).toBe(false);
  });
});
