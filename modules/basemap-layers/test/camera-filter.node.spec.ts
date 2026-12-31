// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {FirstPersonViewport, _GlobeViewport as GlobeViewport, WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {createCameraFilterTest} from '../src/camera-filter';
import {querySourceFeaturesInTiles} from '../src/source-features';
import {bindStyleGlobalState, getCameraFilter, getSymbolTileFilter} from '../src/style-expression';
import {getTileFilterKey, TileFilters} from '../src/tile-filter';
import {getTileTaskGroups} from '../src/tile-task-loader';

const CITY = ['==', ['get', 'kind'], 'city'];
const FLAT = ['<', ['pitch'], 30];
const NEAR = ['<', ['distance-from-camera'], 2];

const createStyleLayer = (filter: unknown, type = 'symbol'): any => ({
  id: 'layer',
  type,
  source: 'tiles',
  'source-layer': 'place',
  ...(filter === undefined ? {} : {filter})
});

const createFeature = (kind: string) => ({
  type: 'Feature',
  properties: {layerName: 'place', kind},
  geometry: {type: 'Point', coordinates: [0.5, 0.5]}
});

describe('the part of a filter that a tile applies', () => {
  const getTileFilter = (filter: unknown) => getSymbolTileFilter(filter, JSON.stringify(filter));

  test('has the conditions of the outer `all` that do not read the camera', () => {
    expect(getTileFilter(['all', CITY, FLAT, NEAR])).toEqual(['all', CITY]);
    expect(getTileFilter(['all', FLAT, NEAR])).toBeUndefined();
    expect(getTileFilter(FLAT)).toBeUndefined();
    expect(getTileFilter(['any', CITY, FLAT])).toBeUndefined();
  });

  test('is the filter itself if the filter does not read the camera', () => {
    // The last two only have the name of an expression.
    for (const filter of [CITY, ['all', CITY], true, null, ['==', 'pitch', 3], ['has', 'bearing']]) {
      expect(getTileFilter(filter)).toBe(filter);
      expect(getCameraFilter(filter)).toBeNull();
    }
  });

  test('follows a filter that is edited in place, and is otherwise the same array', () => {
    const filter: unknown[] = ['all', CITY, FLAT];
    const tileFilter = getTileFilter(filter);
    expect(getTileFilter(filter)).toBe(tileFilter);
    filter[1] = ['has', 'kind'];
    expect(getTileFilter(filter)).toEqual(['all', ['has', 'kind']]);
    // An edit of a condition that is not in the filter now.
    const city = [...CITY];
    const edited: unknown[] = ['all', city, FLAT];
    getTileFilter(edited);
    edited[1] = [...CITY];
    city[2] = 'town';
    expect(getTileFilter(edited)).toEqual(['all', CITY]);
  });

  test('reads the global state of the filter', () => {
    const isKind = ['==', ['get', 'kind'], ['global-state', 'kind']];
    const filter = ['all', isKind, FLAT];
    bindStyleGlobalState(filter, {kind: 'city'});
    const features = [createFeature('city'), createFeature('town')];
    const pass = new TileFilters().createTilePass(features);
    expect(pass.filter(createStyleLayer(filter), 5)).toEqual([features[0]]);
  });

  test('a symbol layer keeps the features that the camera can show', () => {
    const features = [createFeature('city'), createFeature('town')];
    const steep = ['all', CITY, ['>', ['pitch'], 30]];
    const pass = new TileFilters().createTilePass(features);
    expect(pass.filter(createStyleLayer(steep), 5)).toEqual([features[0]]);
    // A layer of another type reads 0 for the pitch and the bearing, and 1 for the distance, as in
    // MapLibre GL JS with `validate: false`. With the validation, MapLibre refuses the style.
    expect(pass.filter(createStyleLayer(steep, 'circle'), 5)).toEqual([]);
    const flat = ['all', ['==', ['pitch'], 0], ['==', ['bearing'], 0], ['==', ['distance-from-camera'], 1]];
    expect(pass.filter(createStyleLayer(flat, 'circle'), 5)).toEqual(features);
  });

  test('the tile worker does not get a global state that only the camera part reads', () => {
    const filter = ['all', CITY, ['<', ['pitch'], ['global-state', 'limit']]];
    // JSON cannot hold a `bigint`.
    bindStyleGlobalState(filter, {limit: 60, other: 1n});
    const [group] = getTileTaskGroups([createStyleLayer(filter)]);
    expect(group.filter).toEqual(['all', CITY]);
    expect(group.globalState).toBeUndefined();
  });

  test('the tile worker gets the filter without the camera', () => {
    const layers = [
      createStyleLayer(['all', CITY, FLAT]),
      createStyleLayer(['all', CITY, NEAR]),
      createStyleLayer(FLAT),
      createStyleLayer(undefined)
    ];
    const groups = getTileTaskGroups(layers);
    // Filters that are different only in the camera have one group.
    expect(groups.map(({filter}) => filter)).toEqual([['all', CITY], undefined]);
    const filters = new TileFilters();
    expect(layers.map(layer => getTileFilterKey(layer, filters.getSnapshot(layer)))).toEqual([
      groups[0].key,
      groups[0].key,
      groups[1].key,
      groups[1].key
    ]);
  });
});

test('the filter of querySourceFeatures does not follow the camera, as in MapLibre GL JS', () => {
  const tile = {index: {x: 0, y: 0, z: 0}, contentReady: true, content: [createFeature('city')]};
  const query = (filter: unknown[]) =>
    querySourceFeaturesInTiles([tile], 'tiles', {type: 'vector'} as any, {sourceLayer: 'place', filter});
  expect(query(['==', ['pitch'], 0])).toHaveLength(1);
  expect(query(['==', ['distance-from-camera'], 1])).toHaveLength(1);
  expect(query(['>', ['bearing'], 0])).toHaveLength(0);
});

describe('the camera that a filter reads', () => {
  const SIZE = {width: 400, height: 400};
  const feature = createFeature('city');

  /** The value of `expression` in `viewport`, to 1/1000. */
  const read = (expression: string, viewport: any, depth = 1): number => {
    let [low, high] = [-1000, 1000];
    while (high - low > 1e-4) {
      const middle = (low + high) / 2;
      const filter = getCameraFilter(['<', [expression], middle])!;
      if (createCameraFilterTest(filter, viewport, 5)(feature, depth)) {
        high = middle;
      } else {
        low = middle;
      }
    }
    return Math.round(high * 1000) / 1000;
  };

  /** The depth of a position, as the placement gives it. */
  const getDepth = (viewport: any, position: number[]) => {
    const [x, y, z = 0] = viewport.projectPosition(position);
    const m = viewport.pixelProjectionMatrix;
    return m[3] * x + m[7] * y + m[11] * z + m[15];
  };

  const place = {longitude: 10, latitude: 45, pitch: 50};
  const VIEWPORTS: [string, any, number][] = [
    ['map', new WebMercatorViewport({...SIZE, ...place, zoom: 9, bearing: 30}), 0.1],
    ['globe', new GlobeViewport({...SIZE, ...place, zoom: 3, bearing: 30} as any), 5]
  ];
  test.each(VIEWPORTS)('on a %s', (_name, viewport, reach) => {
    expect(read('pitch', viewport)).toBe(50);
    expect(read('bearing', viewport)).toBe(30);
    expect(read('distance-from-camera', viewport, getDepth(viewport, [10, 45]))).toBeCloseTo(1, 2);
    expect(read('distance-from-camera', viewport, getDepth(viewport, [10, 45 + reach]))).toBeGreaterThan(1.05);
    expect(read('distance-from-camera', viewport, getDepth(viewport, [10, 45 - reach]))).toBeLessThan(0.96);
  });

  test('the bearing is more than -180 and at most 180', () => {
    const readBearing = (bearing: number) => read('bearing', {bearing});
    expect([0, 180, 181, 270, 360, 450, -90, -180, -190].map(readBearing)).toEqual([
      0, 180, -179, -90, 0, 90, -90, 180, 170
    ]);
  });

  test('the pitch of a first-person view is 90 at the horizon', () => {
    const createViewport = (pitch: number) =>
      new FirstPersonViewport({...SIZE, longitude: 10, latitude: 45, position: [0, 0, 100], pitch});
    expect(read('pitch', createViewport(0))).toBe(90);
    expect(read('pitch', createViewport(30))).toBe(60);
  });

  test('all symbols of an orthographic view have the distance 1', () => {
    const viewport = new WebMercatorViewport({...SIZE, ...place, zoom: 9, orthographic: true});
    expect(read('distance-from-camera', viewport, getDepth(viewport, [10, 45.1]))).toBe(1);
  });
});
