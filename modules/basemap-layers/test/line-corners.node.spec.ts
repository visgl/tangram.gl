// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import {addCornerVertices, getCornerPixels, getPathPixelSize, type CornerOptions} from '../src/line-corners';

/** The rows of lines with these paths, in pixels unless the options say otherwise. */
function createRows(...paths: number[][][]) {
  return paths.map((coordinates, index) => ({
    geometry: {type: 'LineString', coordinates},
    __source: {object: {properties: {index}}}
  }));
}

const PIXELS: CornerOptions = {pixelSize: 1, isGeographic: false, getReach: 5};

/** The path of one line with its added vertices, to a millionth of a pixel. */
function addVertices(path: number[][], options: Partial<CornerOptions> = {}): number[][] {
  const [row] = addCornerVertices(createRows(path), {...PIXELS, ...options});
  return row.geometry.coordinates.map(point => point.map(value => Number(value.toFixed(6)) + 0));
}

describe('getCornerPixels', () => {
  test('is 15 pixels, and 0 for a tile drawn at more than 16 times its size', () => {
    expect([4.2, 5, 9.9, 10, 12.3].map(zoom => getCornerPixels(5, zoom))).toEqual([15, 15, 15, 0, 0]);
  });
});

describe('getPathPixelSize', () => {
  test('is a pixel of the tile at the integer zoom, in tile widths or degrees', () => {
    expect(getPathPixelSize(5, 5.7, false)).toBe(1 / 512);
    expect(getPathPixelSize(5, 7.2, false)).toBe(1 / 2048);
    expect(getPathPixelSize(5, 4.2, false)).toBe(1 / 512);
    expect(getPathPixelSize(5, 5, true)).toBe(360 / 32 / 512);
  });

  test('is 0 for a tile drawn at more than 16 times its size, as MapLibre adds no vertices', () => {
    expect(getPathPixelSize(5, 9.9, false)).toBe(1 / (512 * 16));
    expect(getPathPixelSize(5, 10, false)).toBe(0);
  });
});

describe('addCornerVertices', () => {
  test('adds a vertex 15 pixels before and after a turn of more than 75 degrees', () => {
    expect(addVertices([[0, 0], [100, 0], [100, 100]])).toEqual([
      [0, 0], [85, 0], [100, 0], [100, 15], [100, 100]
    ]);
    const pixelSize = 1 / 512;
    expect(addVertices([[0, 0], [0.25, 0], [0.25, 0.25]], {pixelSize})).toEqual([
      [0, 0], [0.220703, 0], [0.25, 0], [0.25, 0.029297], [0.25, 0.25]
    ]);
  });

  test('puts the vertices behind the inner corner of a wide line', () => {
    // The inner corner is `getReach` times the tangent of half the turn from the corner, and the
    // vertices are 4 pixels of reach behind it. The tangent is 1 at a right angle, and 3 at a turn
    // of 143 degrees.
    expect(addVertices([[0, 0], [100, 0], [100, 100]], {getReach: 30})).toEqual([
      [0, 0], [66, 0], [100, 0], [100, 34], [100, 100]
    ]);
    expect(addVertices([[0, 0], [100, 0], [20, 60]], {getReach: 6})[1]).toEqual([70, 0]);
  });

  describe('of a line with an offset', () => {
    /** The added vertices, and how far each is from the corner in the line's distance. */
    const getShifts = (path: number[][], options: Partial<CornerOptions>) => {
      const [row] = addCornerVertices(createRows(path), {...PIXELS, ...options});
      const {coordinates} = row.geometry;
      return (row as any).distanceShifts?.map(({vertex, segment, share}: any) => {
        const [[ax, ay], [bx, by]] = coordinates.slice(segment, segment + 2);
        return [vertex, Math.round(1e6 * share * Math.hypot(bx - ax, by - ay)) / 1e6];
      });
    };
    // Down is south in a tile: a turn to the right, whose half has a tangent of 1.
    const right = [[0, 0], [100, 0], [100, 100]];

    test('keeps their distance along the line from the corner that the offset moves', () => {
      // The corner of the line moves by 6 pixels into both segments.
      expect(addVertices(right, {getOffset: 6})).toEqual([
        [0, 0], [79, 0], [100, 0], [100, 21], [100, 100]
      ]);
      expect(getShifts(right, {getOffset: 6})).toEqual([[1, 6], [3, -6]]);
      // Out of them, and in a turn to the left.
      expect(getShifts(right, {getOffset: -6})).toEqual([[1, -6], [3, 6]]);
      expect(getShifts([[0, 0], [100, 0], [100, -100]], {getOffset: 6})).toEqual([[1, -6], [3, 6]]);
      expect(getShifts(right, {})).toBeUndefined();
    });

    test('has the same sides with longitudes and latitudes', () => {
      const north = {getOffset: 6, pixelSize: 0.001, isGeographic: true};
      const path = [[0, 0], [0.1, 0], [0.1, -0.1]];
      expect(getShifts(path, north)).toEqual([[1, 0.006], [3, -0.006]]);
    });

    test('adds the vertices to the segments that have them without an offset', () => {
      // 40 pixels have room for two vertices at 15 pixels, but not at 21.
      const short = [[0, 0], [40, 0], [40, 40]];
      expect(addVertices(short, {getOffset: 6})).toEqual([[0, 0], [20, 0], [40, 0], [40, 20], [40, 40]]);
      expect(getShifts(short, {getOffset: 6})).toEqual([[1, 6], [3, -6]]);
      // MapLibre measures the second segment from the vertex at 15 pixels.
      const between = [[0, 0], [100, 0], [100, 50], [0, 50]];
      expect(addVertices(between, {getOffset: 6}).slice(3, 5)).toEqual([[100, 21], [100, 35.5]]);
      // A segment has no vertices where they would be in the join.
      expect(addVertices(short, {getOffset: 18, getReach: 18})).toHaveLength(3);
    });

    test('makes new rows for another offset', () => {
      const rows = createRows(right);
      const previous = addCornerVertices(rows, {...PIXELS, getReach: 30, getOffset: 6});
      expect(addCornerVertices(rows, {...PIXELS, getReach: 30, getOffset: 6}, previous)).toBe(previous);
      expect(addCornerVertices(rows, {...PIXELS, getReach: 30, getOffset: -6}, previous)).not.toBe(previous);
    });
  });

  test('takes the reach of each feature', () => {
    const path = [[0, 0], [100, 0], [100, 100]];
    const rows = addCornerVertices(createRows(path, path), {
      ...PIXELS,
      getReach: feature => (feature.properties.index ? 30 : 5)
    });
    expect(rows.map(row => row.geometry.coordinates[1])).toEqual([[85, 0], [66, 0]]);
    // The rows keep the feature that they draw.
    expect(rows[1].__source.object.properties.index).toBe(1);
  });

  test('adds a vertex only to a segment longer than twice its distance', () => {
    expect(addVertices([[0, 0], [31, 0], [31, 29]])).toEqual([[0, 0], [16, 0], [31, 0], [31, 29]]);
    // Before the second corner, the segment starts at the vertex after the first one.
    expect(addVertices([[0, 0], [100, 0], [100, 40], [0, 40]])).toEqual([
      [0, 0], [85, 0], [100, 0], [100, 15], [100, 40], [85, 40], [0, 40]
    ]);
  });

  test('adds vertices at the corner where a ring starts and ends', () => {
    expect(addVertices([[0, 0], [60, 0], [60, 60], [0, 60], [0, 0]])).toEqual([
      [0, 0], [15, 0], [45, 0], [60, 0], [60, 15], [60, 45], [60, 60],
      [45, 60], [15, 60], [0, 60], [0, 45], [0, 15], [0, 0]
    ]);
  });

  test('takes repeated points once, as MapLibre does', () => {
    expect(addVertices([[0, 0], [100, 0], [100, 0], [100, 0], [100, 100]])).toEqual([
      [0, 0], [85, 0], [100, 0], [100, 15], [100, 100]
    ]);
    expect(addVertices([[0, 0], [60, 0], [60, 60], [0, 0], [0, 0]])).toEqual(
      addVertices([[0, 0], [60, 0], [60, 60], [0, 0]])
    );
  });

  test('measures longitudes and latitudes as Web Mercator draws them', () => {
    // At latitude 60, a degree of latitude is two degrees of longitude long.
    const path = addVertices([[0, 60], [1, 60], [1, 60.5]], {pixelSize: 0.01, isGeographic: true});
    expect(path).toEqual([[0, 60], [0.85, 60], [1, 60], [1, 60.075], [1, 60.5]]);
  });

  test('keeps the rows without a sharp corner', () => {
    const radians = (74 * Math.PI) / 180;
    const rows = createRows(
      [[0, 0], [100, 0]],
      [[0, 0], [100, 0], [100 + 100 * Math.cos(radians), 100 * Math.sin(radians)]],
      [[0, 0], [0, 0], [100, 0]]
    );
    expect(addCornerVertices(rows, PIXELS)).toBe(rows);

    const [sharp] = createRows([[0, 0], [100, 0], [100, 100]]);
    const all = [...rows, sharp];
    expect(addCornerVertices(all, {...PIXELS, pixelSize: 0})).toBe(all);
    const result = addCornerVertices(all, PIXELS);
    expect(result[0]).toBe(rows[0]);
    expect(result[1]).toBe(rows[1]);
    expect(result[3].geometry.coordinates).toHaveLength(5);
    expect(sharp.geometry.coordinates).toHaveLength(3);
  });

  test('keeps the previous rows while their vertices stay the same', () => {
    const paths = [[[0, 0], [100, 0], [100, 100]], [[0, 0], [100, 0]]];
    const rows = createRows(...paths);
    const previous = addCornerVertices(rows, PIXELS);
    expect(addCornerVertices(rows, {...PIXELS, getReach: 10}, previous)).toBe(previous);
    const wide = addCornerVertices(rows, {...PIXELS, getReach: 30}, previous);
    expect(wide[0].geometry.coordinates[1]).toEqual([66, 0]);
    expect(wide[1]).toBe(previous[1]);
    // The same paths of other features.
    const other = createRows(...paths);
    expect(addCornerVertices(other, PIXELS, previous)[0].__source).toBe(other[0].__source);
  });
});

test('a line with a gradient makes its rows again only for a width that moves its vertices', () => {
  const [tiles]: any[] = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 4,
    styleDefinition: {
      version: 8,
      sources: {routes: {type: 'geojson', lineMetrics: true, data: {type: 'FeatureCollection', features: []}}},
      layers: [{
        id: 'route', type: 'line', source: 'routes',
        paint: {'line-width': 4, 'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, 'red', 1, 'blue']}
      }]
    } as any
  });
  const coordinates = [[0, 0], [0.4, 0], [0.4, 0.4]];
  const [layer] = tiles.props.renderSubLayers({
    id: 'tile',
    data: [{type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates}}],
    tile: {index: {x: 8, y: 8, z: 4}},
    coordinateSystem: 'cartesian',
    coordinateOrigin: [0, 0, 0],
    modelMatrix: null,
    extensions: [],
    opacity: 1,
    visible: true
  }).flat().filter(Boolean);
  expect(layer.props.getLineReach).toBe(2);
  const rows: any[][] = [];
  const onAfterUpdate = ({subLayers}: {subLayers: any[]}) => {
    rows.push(subLayers.find(({id}) => id.endsWith('linestrings')).props.data);
  };
  const device = new NullDevice({});
  testLayer({
    Layer: layer.constructor,
    device,
    draw: false,
    onError: error => {
      throw error;
    },
    testCases: [
      // `data` is not an enumerable prop.
      {title: 'a width of 4 pixels', props: {...layer.props, data: layer.props.data}, onAfterUpdate},
      {title: '16 pixels', updateProps: {getLineReach: 8} as any, onAfterUpdate},
      {title: '80 pixels', updateProps: {getLineReach: 40} as any, onAfterUpdate}
    ]
  });
  device.destroy();
  const [first, same, wide] = rows;
  expect(first[0].geometry.coordinates).toHaveLength(5);
  expect(same).toBe(first);
  expect(wide[0].geometry.coordinates).toHaveLength(5);
  expect(wide[0].geometry.coordinates).not.toEqual(first[0].geometry.coordinates);
});
