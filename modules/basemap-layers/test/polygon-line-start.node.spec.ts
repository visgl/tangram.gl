// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// MapLibre GL JS measures the ring of a polygon from the vertex before its start
// (`LineBucket.addLine`): the dashes and the pattern of its outline begin with the length of the last
// segment. Those of a line begin with 0, also when the line is closed.
import {_GlobeViewport as GlobeViewport, WebMercatorViewport, type Viewport} from '@deck.gl/core';
import {GeoJsonLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {GlobeTileClipExtension} from '../src/globe-tile-clip-extension';
import {addCornerVertices} from '../src/line-corners';
import {LineDashExtension} from '../src/line-dash-extension';
import {LinePatternExtension} from '../src/line-pattern-extension';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';
import {getLastVertex} from '../src/ring-vertices';

const device = new NullDevice({});
const MAP = new WebMercatorViewport({width: 256, height: 256, longitude: 0, latitude: 0, zoom: 5});
const GLOBE = new GlobeViewport({width: 256, height: 256, longitude: 0, latitude: 0, zoom: 1});

const createFeature = (type: string, coordinates: unknown) => ({
  type: 'Feature',
  properties: {},
  geometry: {type, coordinates}
});

const DASHES = {extensions: [new LineDashExtension()], getLineDash: [2, 1]};
/** An image that is as long as the line is wide, on a line that is 2 units wide. */
const PATTERN = {
  extensions: [new LinePatternExtension()],
  linePatternMapping: {stripes: {x: 0, y: 0, width: 8, height: 8}},
  getLinePattern: 'stripes',
  getLinePatternWidth: 2
};

type OutlineStarts = {rings: number[]; lines: number[]};

/** The distance at the start of each ring and line that `GeoJsonLayer` draws of these features. */
function getOutlineStarts(
  data: unknown[],
  props: Record<string, unknown>,
  viewport: Viewport = MAP
): OutlineStarts {
  const starts: OutlineStarts = {rings: [], lines: []};
  testLayer({
    Layer: GeoJsonLayer as any,
    device,
    viewport,
    draw: false,
    onError: error => {
      throw error;
    },
    testCases: [
      {
        props: {id: 'outline', data, stroked: true, filled: false, ...props},
        onAfterUpdate: ({layer}: any) => {
          for (const [part, id] of [['rings', 'polygons-stroke'], ['lines', 'linestrings']] as const) {
            const subLayer = layer.getSubLayers().find((candidate: any) => candidate.id.endsWith(id));
            if (!subLayer) continue;
            const {instanceLineDashes, instanceLinePatterns} =
              subLayer.getAttributeManager().getAttributes();
            const {value, size} = instanceLineDashes ?? instanceLinePatterns;
            const {pathTesselator} = subLayer.state;
            // The first value of the first segment of each path.
            starts[part] = subLayer.props.data.map(
              (_: unknown, row: number) => value[pathTesselator.getPathSegmentIndices(row)[0] * size]
            );
          }
        }
      }
    ] as any
  });
  return starts;
}

/** Expects each value to be equal but for the precision of a 32-bit attribute. */
function expectValues(actual: number[], expected: number[]): void {
  const round = (value: number) => Number(value.toFixed(4)) + 0;
  expect(actual.map(round)).toEqual(expected.map(round));
}

describe('getLastVertex', () => {
  const RING = [[0, 0], [4, 0], [4, 3], [0, 0]];

  test('is the vertex before the position that closes the ring', () => {
    expect(getLastVertex(RING)).toEqual([4, 3]);
    expect(getLastVertex([...RING, [0, 0]])).toEqual([4, 3]);
    expect(getLastVertex([[0, 0], [0, 0]])).toEqual([0, 0]);
  });

  test('is not a vertex that a corner of a pattern got', () => {
    const [{geometry}] = addCornerVertices([{geometry: {coordinates: [[0, 0], [90, 0], [90, 90], [0, 0]]}}], {
      pixelSize: 1,
      isGeographic: false,
      getReach: 0
    });
    expect(geometry.coordinates.length).toBeGreaterThan(4);
    expect(getLastVertex(geometry.coordinates)).toEqual([90, 90]);
  });

  test.each(['globe', 'projected'] as const)('is not a vertex that a %s view got', view => {
    const square = [[0, 0], [0.75, 0], [0.75, 0.5], [0, 0.5], [0, 0]];
    const features = [createFeature('Polygon', [square]), createFeature('MultiPolygon', [[square], [square]])];
    const [polygon, multiPolygon] = getTileFeaturesInLngLat(features, {x: 1, y: 1, z: 2}, view);
    const [ring] = polygon.geometry.coordinates;
    expect(ring.length).toBeGreaterThan(square.length);
    const expected = ring.filter(([longitude]: number[]) => longitude === ring[0][0]).at(-2);
    expect(expected).not.toEqual(getLastVertex(ring));
    // The left side of the square: from its middle to its top.
    const [, bottom] = getLastVertex(ring);
    expect(getLastVertex(ring)[0]).toBe(ring[0][0]);
    expect(bottom).toBe(Math.min(...ring.map((position: number[]) => position[1])));
    expect(getLastVertex(multiPolygon.geometry.coordinates[1][0])).toEqual(getLastVertex(ring));
  });
});

describe('the dashes and the pattern of an outline', () => {
  const RING = [[0, 0], [9, 0], [9, 6], [3, 4], [0, 0]];
  const HOLE = [[3, 1], [5, 3], [7, 1], [3, 1]];
  const getLength = (from: number[], to: number[]) => {
    const [a, b] = [from, to].map(position => MAP.projectFlat(position));
    return Math.hypot(b[0] - a[0], b[1] - a[1]);
  };
  const FEATURES = [
    createFeature('Polygon', [RING, HOLE]),
    createFeature('MultiPolygon', [[RING.slice().reverse()], [HOLE]]),
    createFeature('LineString', RING)
  ];
  const LENGTHS = [
    getLength([3, 4], [0, 0]),
    getLength([7, 1], [3, 1]),
    getLength([9, 0], [0, 0]),
    getLength([7, 1], [3, 1])
  ];

  test('begin with the length of the last segment of a ring, and with 0 on a closed line', () => {
    const dashes = getOutlineStarts(FEATURES, DASHES);
    expectValues(dashes.rings, LENGTHS);
    expect(dashes.lines).toEqual([0]);
    const pattern = getOutlineStarts(FEATURES, PATTERN);
    // In repeats of the image.
    expectValues(pattern.rings, LENGTHS.map(length => length / 2));
    expect(pattern.lines).toEqual([0]);
  });

  /** The distance at the start of a ring in a tile of a globe. The ring is in units of the world. */
  function getGlobeStart(ring: number[][], z: number): number {
    const tile = {x: 2 ** (z - 1), y: 2 ** (z - 1), z};
    const tileSize = 512 / 2 ** z;
    const feature = createFeature('Polygon', [ring.map(position => position.map(value => value / tileSize))]);
    const props = {
      ...DASHES,
      extensions: [new GlobeTileClipExtension(), ...DASHES.extensions],
      globeTile: [tile.x, tile.y, tile.z]
    };
    const {rings} = getOutlineStarts(getTileFeaturesInLngLat([feature], tile, 'globe'), props, GLOBE);
    expect(rings).toHaveLength(1);
    return rings[0];
  }

  test('begin after the last edge of a grid of 1/512 of the world on a globe', () => {
    // Left, over the edges at 7, 6, 5, 4, 3 and 2.
    const left = [[1.625, 1], [1.625, 9], [7.5, 9], [7.5, 1], [1.625, 1]];
    expectValues([getGlobeStart(left, 5)], [0.375]);
    // Down and to the right. The edge at y = 3 is nearer to the start than the edge at x = 2.
    const slope = [[2.75, 3.25], [9, 3.25], [9, 1.25], [0.75, 1.25], [2.75, 3.25]];
    expectValues([getGlobeStart(slope, 5)], [Math.hypot(0.25, 0.25)]);
    // A start on an edge, and one that is less than half a unit of the tile from it.
    for (const x of [2, 2 + 0.4 / 512]) {
      expectValues([getGlobeStart([[x, 3], [x, 9], [5.5, 9], [5.5, 3], [x, 3]], 5)], [1]);
    }
    // No edge between the last two vertices.
    expectValues([getGlobeStart([[1.25, 1], [9, 9], [1.75, 9], [1.75, 1], [1.25, 1]], 5)], [0.5]);
  });

  test('begin with the length of the complete last segment in the deep tiles of a globe', () => {
    const ring = [[0.25, 0.5], [1.125, 0.875], [1.125, 0.5], [0.25, 0.5]];
    expectValues([getGlobeStart(ring, 8), getGlobeStart(ring, 9)], [0.75, 0.875]);
  });
});
