// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeViewport as GlobeViewport, LayerManager} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {getFillRowsToPoles} from '../src/globe-poles';
import {createGlobeTileMesh, ProjectedBitmapLayer} from '../src/projected-bitmap-layer';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';

/** The latitude of the north edge of the Web Mercator tiles. */
const EDGE = 85.0511287798066;

type Tile = [x: number, y: number, z: number];

/** The rows of the fill of a tile, for one polygon in tile coordinates from 0 to 1. */
function getRows(rings: number[][][], tile: Tile) {
  const [x, y, z] = tile;
  const feature = {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: rings}};
  const [{geometry}] = getTileFeaturesInLngLat([feature], {x, y, z}, 'globe');
  const rows = [{geometry, __source: {index: 7}}];
  return {rows, result: getFillRowsToPoles(rows, tile)};
}

const box = (west: number, north: number, east: number, south: number) => [
  [west, north],
  [east, north],
  [east, south],
  [west, south],
  [west, north]
];

/** The least and the greatest value of the positions of a ring, along an axis. */
const getRange = (ring: number[][], axis: number) => [
  Math.min(...ring.map(position => position[axis])),
  Math.max(...ring.map(position => position[axis]))
];

/** The range of the longitudes of each row, from west to east. */
const getLongitudes = (rows: {geometry: {coordinates: number[][][]}}[]) =>
  rows.map(row => getRange(row.geometry.coordinates[0], 0)).sort(([a], [b]) => a - b);

/** The area of a polygon in square degrees: its outer ring without its holes. */
function getArea(rings: number[][][]): number {
  const areas = rings.map(ring =>
    Math.abs(
      ring.reduce((sum, [x, y], index) => {
        const [nextX, nextY] = ring[(index + 1) % ring.length];
        return sum + (x * nextY - nextX * y) / 2;
      }, 0)
    )
  );
  return areas.reduce((sum, area, index) => (index ? sum - area : area), 0);
}

describe('getFillRowsToPoles', () => {
  test('keeps the rows of a tile that has no edge at a pole', () => {
    const {rows, result} = getRows([box(-0.1, -0.1, 1.1, 1.1)], [1, 1, 2]);
    expect(result).toBe(rows);
  });

  test('keeps a polygon that does not reach the edge of the world', () => {
    const {rows, result} = getRows([box(0.1, 0.1, 1.1, 1.1)], [1, 0, 2]);
    expect(result).toBe(rows);
  });

  test('keeps a polygon that only touches the edge of the world with a vertex', () => {
    const {rows, result} = getRows([[[0.5, 0], [0.9, 0.5], [0.1, 0.5], [0.5, 0]]], [1, 0, 2]);
    expect(result).toBe(rows);
  });

  test.each([
    ['the north pole', [1, 0, 2], box(0.25, -0.05, 0.75, 0.5), EDGE, 90],
    ['the north pole, without a buffer', [1, 0, 2], box(0.25, 0, 0.75, 0.5), EDGE, 90],
    ['the south pole', [1, 3, 2], box(0.25, 0.5, 0.75, 1.05), -EDGE, -90],
    ['the south pole, without a buffer', [1, 3, 2], box(0.25, 0.5, 0.75, 1), -EDGE, -90]
  ] as const)('stretches a polygon to %s', (_title, tile, ring, edge, pole) => {
    const {result} = getRows([ring], [...tile]);
    expect(result).toHaveLength(2);
    // The parts keep the source of the row: accessors and picking use it.
    expect(result.map(row => row.__source.index)).toEqual([7, 7]);
    const [inside, strip] = result.map(row => row.geometry.coordinates[0]);
    // The two parts have the vertices on the edge in common.
    expect(getRange(inside, 0)).toEqual([-67.5, -22.5]);
    expect(getRange(strip, 0)).toEqual([-67.5, -22.5]);
    const [low, high] = getRange(strip, 1);
    expect(low).toBeCloseTo(Math.min(edge, pole), 9);
    expect(high).toBeCloseTo(Math.max(edge, pole), 9);
    expect(getRange(inside, 1)[pole > 0 ? 1 : 0]).toBe(pole > 0 ? low : high);
  });

  test('keeps the heights of the edge', () => {
    const ring = [[-10, 80, 500], [10, 80, 500], [10, EDGE, 500], [-10, EDGE, 500], [-10, 80, 500]];
    // The tile coordinates of the ring do not matter here: the rows already have longitudes and latitudes.
    const [{geometry}] = getRows([box(0.45, 0, 0.55, 0.5)], [0, 0, 0]).rows;
    const edge = Math.max(...geometry.coordinates[0].map((position: number[]) => position[1]));
    const rows = [{geometry: {coordinates: [ring.map(([x, y, height]) => [x, y === EDGE ? edge : y, height])]}}];
    const result = getFillRowsToPoles(rows, [0, 0, 0]);
    expect(result).toHaveLength(2);
    expect(result.flatMap(row => row.geometry.coordinates[0]).map(position => position[2])).toEqual(Array(10).fill(500));
  });

  test('stretches the tile of level 0 to the two poles', () => {
    const {result} = getRows([box(0, 0, 1, 1)], [0, 0, 0]);
    const latitudes = result.map(row => getRange(row.geometry.coordinates[0], 1).map(Math.round));
    expect(latitudes.sort(([a], [b]) => a - b)).toEqual([[-90, -85], [-85, 85], [85, 90]]);
  });

  test('makes one part for each side on the edge', () => {
    // A bay reaches the edge between two sides of the polygon.
    const ring = [
      [0, -0.05],
      [0.25, -0.05],
      [0.25, 0.25],
      [0.75, 0.25],
      [0.75, -0.05],
      [1, -0.05],
      [1, 0.5],
      [0, 0.5],
      [0, -0.05]
    ];
    const {result} = getRows([ring], [1, 0, 2]);
    expect(getLongitudes(result.slice(1))).toEqual([[-90, -67.5], [-22.5, 0]]);
  });

  test('stretches a hole that reaches the edge', () => {
    const {result} = getRows([box(0, -0.05, 1, 0.5), box(0.25, -0.05, 0.75, 0.25)], [1, 0, 2]);
    expect(result.map(row => row.geometry.coordinates.length)).toEqual([1, 1, 1]);
    expect(getLongitudes(result.slice(1))).toEqual([[-90, -67.5], [-22.5, 0]]);
  });

  test('keeps a hole that does not reach the edge', () => {
    const hole = box(0.25, 0.1, 0.75, 0.25);
    const {rows, result} = getRows([box(0, -0.05, 1, 0.5), hole], [1, 0, 2]);
    expect(result).toHaveLength(2);
    expect(result[0].geometry.coordinates).toHaveLength(2);
    expect(result[0].geometry.coordinates[1]).toEqual(rows[0].geometry.coordinates[1]);
    expect(getArea(result[1].geometry.coordinates)).toBeCloseTo(90 * (90 - EDGE), 6);
  });

  test('leaves out a polygon that is only in the buffer past the edge', () => {
    const {result} = getRows([box(0.25, -0.05, 0.75, -0.01)], [1, 0, 2]);
    expect(result).toEqual([]);
  });
});

describe('createGlobeTileMesh', () => {
  /** The bounds of a tile: west, south, east, north. */
  const getBounds = ([x, y, z]: Tile): number[] => {
    const toLatitude = (row: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / 2 ** z))) * 180) / Math.PI;
    return [(360 * x) / 2 ** z - 180, toLatitude(y + 1), (360 * (x + 1)) / 2 ** z - 180, toLatitude(y)];
  };
  /** The triangles of a mesh, each one as three vertices `[longitude, latitude, u, v]`. */
  const getTriangles = (tile: Tile) => {
    const {positions, texCoords, indices, vertexCount} = createGlobeTileMesh(getBounds(tile));
    expect(indices).toHaveLength(vertexCount);
    const vertices = Array.from(indices, index => [
      ...positions.slice(index * 3, index * 3 + 2),
      ...texCoords.slice(index * 2, index * 2 + 2)
    ]);
    return Array.from({length: vertexCount / 3}, (_, index) => vertices.slice(index * 3, index * 3 + 3));
  };

  test('has the cells of the mesh of MapLibre GL JS, uniform in Web Mercator', () => {
    for (const [tile, cells] of [[[0, 0, 0], 128], [[0, 0, 1], 64], [[1, 1, 2], 32], [[70, 50, 7], 32]] as [Tile, number][]) {
      const [, y, z] = tile;
      const triangles = getTriangles(tile).filter(vertices => vertices.every(([, latitude]) => Math.abs(latitude) < 90));
      expect(triangles).toHaveLength(2 * cells ** 2);
      for (const [, latitude, , v] of triangles.flat()) {
        const row = (0.5 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / (2 * Math.PI)) * 2 ** z - y;
        expect(v).toBeCloseTo(row, 5);
      }
    }
  });

  test('goes on to the poles from the edges of the world, with the edge of the image', () => {
    const isAtPole = ([, latitude]: number[]) => Math.abs(latitude) === 90;
    for (const [tile, poles] of [[[0, 0, 0], [90, -90]], [[2, 0, 2], [90]], [[2, 3, 2], [-90]], [[2, 1, 2], []]] as [Tile, number[]][]) {
      const [west, , east] = getBounds(tile);
      const triangles = getTriangles(tile);
      const atPoles = triangles.filter(vertices => vertices.some(isAtPole));
      expect(atPoles).toHaveLength(poles.length * (tile[2] === 0 ? 128 : 32));
      for (const pole of poles) {
        const parts = atPoles.filter(vertices => vertices.some(([, latitude]) => latitude === pole));
        // One triangle for each cell along the edge, from the west to the east edge of the tile
        let covered = 0;
        for (const vertices of parts) {
          const [top, ...others] = [...vertices].sort((a, b) => Number(isAtPole(b)) - Number(isAtPole(a)));
          const longitudes = others.map(([longitude]) => longitude).sort((a, b) => a - b);
          covered += longitudes[1] - longitudes[0];
          expect(top[0]).toBeCloseTo((longitudes[0] + longitudes[1]) / 2, 4);
          for (const [, latitude] of others) expect(latitude).toBeCloseTo(Math.sign(pole) * EDGE, 6);
          for (const [, , , v] of vertices) expect(v).toBe(pole > 0 ? 0 : 1);
        }
        expect(covered).toBeCloseTo(east - west, 6);
      }
      // All faces point up: a culled back face never shows.
      for (const [a, b, c] of triangles) {
        expect((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).toBeGreaterThan(0);
      }
    }
  });

  test('is the mesh of a layer only for an image that is uniform in Web Mercator', () => {
    const viewport = new GlobeViewport({width: 64, height: 64, longitude: 0, latitude: 0, zoom: 0});
    const manager = new LayerManager(new NullDevice({}), {viewport});
    const bounds = getBounds([0, 0, 1]) as [number, number, number, number];
    const getNorth = (imageCoordinateSystem: 'cartesian' | 'lnglat') => {
      const image = new ProjectedBitmapLayer({id: 'image', bounds, _imageCoordinateSystem: imageCoordinateSystem});
      manager.setLayers([image]);
      const {positions} = image.state.mesh;
      return Math.max(...Array.from(positions as Float64Array).filter((_, index) => index % 3 === 1));
    };
    expect(getNorth('cartesian')).toBe(90);
    expect(getNorth('lnglat')).toBeCloseTo(EDGE, 6);
    expect(getNorth('cartesian')).toBe(90);
    manager.setLayers([]);
    manager.finalize();
  });
});
