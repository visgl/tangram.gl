// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A path-mode dash stores the distance along each path. For the flat Cartesian paths of a
// vector tile in a Web Mercator viewport, these distances do not change with the view, so
// `DrapedPathLayer` keeps them when only the viewport changes.
import {WebMercatorViewport, _GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import {PathLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer} from '../src/draped-geometry';

const device = new NullDevice({});
const DASH = new PathStyleExtension({dash: true, dashMode: 'path'});
/** deck.gl declares the attribute update of the path dash distances as private. */
const DASH_PROTOTYPE = PathStyleExtension.prototype as unknown as {calculateDashMetrics(...args: unknown[]): void};

/** Tile 14/2620/6333 (San Francisco) in the Web Mercator world space of deck.gl (512 units). */
const TILE_SIZE = 512 / 2 ** 14;
const ORIGIN: [number, number, number] = [2620 * TILE_SIZE, 512 - 6333 * TILE_SIZE, 0];
const MODEL_MATRIX = [TILE_SIZE, 0, 0, 0, 0, -TILE_SIZE, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const PATHS = [
  [[0.05, 0.1], [0.9, 0.15], [0.92, 0.6], [0.3, 0.95]],
  [[0.1, 0.5], [0.2, 0.52], [0.25, 0.9]],
  [[0.6, 0.1], [0.8, 0.1], [0.8, 0.3], [0.6, 0.3], [0.6, 0.1]]
];

const VIEWS = [
  {longitude: -122.4267, latitude: 37.7598, zoom: 14.7},
  {longitude: -122.4267, latitude: 37.7598, zoom: 15.3},
  {longitude: -122.4267, latitude: 37.7398, zoom: 15.3},
  {longitude: -122.4567, latitude: 37.7398, zoom: 13.1},
  {longitude: -122.4267, latitude: 37.7598, zoom: 11.6},
  {longitude: -122.4267, latitude: 37.7598, zoom: 12.4},
  {longitude: -122.4167, latitude: 37.7798, zoom: 16.9, pitch: 40, bearing: 15}
].map(view => new WebMercatorViewport({width: 512, height: 640, ...view}));

function props(overrides: Record<string, unknown> = {}) {
  return {
    id: 'dash',
    data: PATHS,
    getPath: (path: number[][]) => path,
    coordinateSystem: 'cartesian',
    coordinateOrigin: ORIGIN,
    modelMatrix: MODEL_MATRIX,
    extensions: [DASH],
    getDashArray: [3, 2],
    ...overrides
  };
}

function dashValues(layer: any): number[] {
  const attribute = layer.getAttributeManager().getAttributes().instanceDashOffsets;
  return Array.from(attribute.value.subarray(0, layer.getNumInstances() * attribute.size));
}

/** The dash distances of a new layer at one viewport. */
function freshValues(viewport: WebMercatorViewport, overrides?: Record<string, unknown>): number[] {
  let values: number[] = [];
  testLayer({
    Layer: DrapedPathLayer as any,
    device,
    viewport,
    draw: false,
    onError: error => {
      throw error;
    },
    testCases: [
      {
        title: 'new layer',
        props: props(overrides),
        onAfterUpdate: ({layer}: {layer: any}) => {
          values = dashValues(layer);
        }
      }
    ]
  });
  return values;
}

/** Move one layer through the viewports. Return the number of dash calculations and the values. */
function route(viewports: unknown[], overrides?: Record<string, unknown>, Layer: unknown = DrapedPathLayer) {
  const calculate = vi.spyOn(DASH_PROTOTYPE, 'calculateDashMetrics');
  const values: number[][] = [];
  testLayer({
    Layer: Layer as any,
    device,
    viewport: viewports[0] as WebMercatorViewport,
    // The test runner activates a test case viewport only when it draws.
    draw: true,
    onError: error => {
      throw error;
    },
    testCases: viewports.map((viewport, i) => ({
      title: 'view ' + i,
      ...(i ? {updateProps: {}} : {props: props(overrides)}),
      viewport,
      onAfterUpdate: ({layer}: {layer: any}) => values.push(dashValues(layer))
    })) as any
  });
  const calls = calculate.mock.calls.length;
  calculate.mockRestore();
  return {calls, values};
}

/** The layer calculates the distances as often as PathLayer does, and more than once. */
function expectPathLayerUpdates(overrides: Record<string, unknown>) {
  const expected = route(VIEWS, overrides, PathLayer);
  expect(expected.calls).toBeGreaterThan(1);
  const actual = route(VIEWS, overrides);
  expect(actual.calls).toBe(expected.calls);
  expect(actual.values).toEqual(expected.values);
}

afterEach(() => vi.restoreAllMocks());

describe('flat path dash distances', () => {
  test('a flat tile path keeps its dash distances when only the Web Mercator view changes', () => {
    // PathLayer calculates again for each new center latitude and at the zoom 12 crossing.
    expect(route(VIEWS, {}, PathLayer).calls).toBe(5);
    const {calls, values} = route(VIEWS);
    expect(calls).toBe(1);
    // The kept values are those of a new layer at each viewport.
    for (const [i, viewport] of VIEWS.entries()) {
      const fresh = freshValues(viewport);
      expect(fresh.length).toBeGreaterThan(0);
      expect(values[i]).toEqual(fresh);
    }
  });

  test('a view change of a flat tile path does not calculate the projection scale', () => {
    const scale = vi.spyOn(PathLayer.prototype as any, 'getPathProjectionScale');
    route(VIEWS.slice(0, 1));
    const first = scale.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    scale.mockClear();
    route(VIEWS);
    expect(scale.mock.calls.length).toBe(first);
  });

  test('a prop change after kept views uses the last viewport and calculates once', () => {
    const calculate = vi.spyOn(DASH_PROTOTYPE, 'calculateDashMetrics');
    let values: number[] = [];
    testLayer({
      Layer: DrapedPathLayer as any,
      device,
      viewport: VIEWS[0],
      draw: true,
      onError: error => {
        throw error;
      },
      testCases: [
        {props: props()},
        {updateProps: {}, viewport: VIEWS[2]},
        // A paint change keeps the geometry, so the distances stay.
        {updateProps: {getDashArray: [4, 1]}, viewport: VIEWS[2]},
        {
          updateProps: {data: [...PATHS, [[0.2, 0.2], [0.4, 0.7]]]},
          viewport: VIEWS[2],
          onAfterUpdate: ({layer}: {layer: any}) => {
            values = dashValues(layer);
          }
        }
      ] as any
    });
    expect(calculate.mock.calls.length).toBe(2);
    expect(values).toEqual(freshValues(VIEWS[2], {data: [...PATHS, [[0.2, 0.2], [0.4, 0.7]]]}));
  });

  test('flat paths keep their distances in memory that had paths with height', () => {
    const raised = PATHS.map(path => path.map(([x, y]) => [x, y, 12]));
    const calculate = vi.spyOn(DASH_PROTOTYPE, 'calculateDashMetrics');
    testLayer({
      Layer: DrapedPathLayer as any,
      device,
      viewport: VIEWS[0],
      draw: true,
      onError: error => {
        throw error;
      },
      testCases: [
        {props: props({data: raised})},
        // The positions of one path do not fill the array of the three paths before it.
        {updateProps: {data: [PATHS[1]]}, viewport: VIEWS[0]},
        {updateProps: {}, viewport: VIEWS[1]},
        {updateProps: {}, viewport: VIEWS[2]}
      ] as any
    });
    expect(calculate.mock.calls.length).toBe(2);
  });

  test('paths with height calculate the distances again', () => {
    const raised = PATHS.map(path => path.map(([x, y]) => [x, y, 12]));
    expectPathLayerUpdates({data: raised});
  });

  test('a model matrix that moves z calculates the distances again', () => {
    const lifted = MODEL_MATRIX.slice();
    lifted[14] = 4;
    expectPathLayerUpdates({modelMatrix: lifted});
  });

  test('a geographic path calculates the distances again', () => {
    const lngLat = PATHS.map(path => path.map(([x, y]) => [-122.43 + x * 0.02, 37.75 + y * 0.02]));
    expectPathLayerUpdates({
      data: lngLat,
      coordinateSystem: 'lnglat',
      coordinateOrigin: [0, 0, 0],
      modelMatrix: null
    });
  });

  test('a globe viewport keeps the PathLayer update', () => {
    const globe = [
      new GlobeViewport({width: 512, height: 640, longitude: -122.4, latitude: 37.7, zoom: 3}),
      new GlobeViewport({width: 512, height: 640, longitude: -100, latitude: 20, zoom: 4})
    ];
    const keep = vi.spyOn(DrapedPathLayer.prototype as any, 'canKeepDashDistances');
    route(globe);
    for (const result of keep.mock.results) {
      expect(result.value).toBe(false);
    }
  });
  test('a switch from a globe viewport to Web Mercator calculates the distances again', () => {
    const globe = new GlobeViewport({width: 512, height: 640, longitude: -122.4267, latitude: 37.7598, zoom: 11.5});
    const views = [globe, VIEWS[0], VIEWS[2]];
    const expected = route(views, {}, PathLayer);
    const actual = route(views);
    // The first Web Mercator view calculates again. Only the last move is skipped.
    expect(actual.calls).toBe(expected.calls - 1);
    expect(actual.values).toEqual(expected.values);
    expect(actual.values[1]).toEqual(freshValues(VIEWS[0]));
  });

  // Each prop change goes through the PathLayer update, also when the view moves in the same frame.
  test.each([
    ['data', {data: [...PATHS, [[0.2, 0.2], [0.4, 0.7]]]}],
    ['getDashArray', {getDashArray: [4, 1]}],
    ['dashJustified', {dashJustified: true}],
    ['getPath and its update trigger', {getPath: (path: number[][]) => path.slice().reverse(), updateTriggers: {getPath: 1}}],
    ['coordinateSystem', {coordinateSystem: 'lnglat', coordinateOrigin: [0, 0, 0], modelMatrix: null,
      data: PATHS.map(path => path.map(([x, y]) => [-122.43 + x * 0.02, 37.75 + y * 0.02]))}],
    ['modelMatrix', {modelMatrix: MODEL_MATRIX.map((v, i) => (i === 0 || i === 5 ? v * 2 : v))}],
    ['coordinateOrigin', {coordinateOrigin: [ORIGIN[0] + TILE_SIZE, ORIGIN[1], 0]}],
    ['wrapLongitude', {wrapLongitude: true}],
    ['billboard', {billboard: true}],
    ['widthUnits', {widthUnits: 'meters'}]
  ] as [string, Record<string, unknown>][])('a change of %s updates as in PathLayer', (_name, change) => {
    const run = (Layer: unknown) => {
      const calculate = vi.spyOn(DASH_PROTOTYPE, 'calculateDashMetrics');
      const values: number[][] = [];
      testLayer({
        Layer: Layer as any,
        device,
        viewport: VIEWS[0],
        draw: true,
        onError: error => {
          throw error;
        },
        testCases: [
          {title: 'first', props: props()},
          {title: 'moved', updateProps: {}, viewport: VIEWS[2]},
          {
            title: 'changed',
            updateProps: change,
            viewport: VIEWS[3],
            onAfterUpdate: ({layer}: {layer: any}) => {
              values.push(dashValues(layer));
            }
          }
        ] as any
      });
      const calls = calculate.mock.calls.length;
      calculate.mockRestore();
      return {calls, values};
    };
    const expected = run(PathLayer);
    const actual = run(DrapedPathLayer);
    // The branch skips the calculation of the 'moved' case only.
    expect(actual.calls).toBe(expected.calls - 1);
    expect(actual.values).toEqual(expected.values);
  });

  test('a change of the extension list updates as in PathLayer', () => {
    const shouldUpdate = vi.spyOn(PathLayer.prototype, 'updateState');
    testLayer({
      Layer: DrapedPathLayer as any,
      device,
      viewport: VIEWS[0],
      draw: true,
      onError: error => {
        throw error;
      },
      testCases: [
        {title: 'first', props: props()},
        {title: 'no dash', updateProps: {extensions: []}, viewport: VIEWS[2]}
      ] as any
    });
    expect(shouldUpdate).toHaveBeenCalledTimes(2);
  });
});
