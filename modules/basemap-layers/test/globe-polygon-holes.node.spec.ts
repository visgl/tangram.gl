// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {expect, test} from 'vitest';
import {DrapedPolygonLayer} from '../src/draped-geometry';
import {getCorrectedTriangles} from '../src/globe-triangulation';

type Box = [west: number, south: number, east: number, north: number];

/** A closed ring along the sides of a box, with `parts` steps on each side. */
function getRing([west, south, east, north]: Box, parts: number): number[][] {
  const corners = [[west, south], [east, south], [east, north], [west, north], [west, south]];
  return corners.slice(1).flatMap(([x, y], index) => {
    const [fromX, fromY] = corners[index];
    return Array.from({length: parts}, (_, step) => [
      fromX + ((x - fromX) * step) / parts,
      fromY + ((y - fromY) * step) / parts
    ]);
  }).concat([[west, south]]);
}

const getArea = ([west, south, east, north]: Box) => (east - west) * (north - south);

/** The area of a ring in longitude and latitude. */
function getRingArea(ring: number[][]): number {
  const area = ring.reduce((sum, [x, y], index) => {
    const [nextX, nextY] = ring[(index + 1) % ring.length];
    return sum + (x * nextY - nextX * y) / 2;
  }, 0);
  return Math.abs(area);
}

/** Measures the triangles of a polygon on a globe. */
function measureTriangles(
  rings: number[][][],
  [west, south]: Box,
  resolution: number,
  cellSize: number,
  Layer: any = DrapedPolygonLayer
) {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  const viewport = new GlobeViewport({
    width: 256, height: 256, zoom: 3, resolution,
    longitude: west, latitude: Math.max(-80, Math.min(80, south))
  });
  /** The area that the triangles cover in longitude and latitude. */
  let area = 0;
  /** The number of triangles that look to the center of the globe: it does not draw them. */
  let inward = 0;
  /** The number of triangles on one line of longitude or latitude: on the sphere, they can cross a hole. */
  let flat = 0;
  /** The number of vertices in a side of a triangle that does not have them: a gap can be there. */
  let gaps = 0;
  testLayer({
    Layer,
    device,
    draw: false,
    onError: error => { throw error; },
    viewport,
    testCases: [{
      title: 'polygons',
      props: {
        id: 'polygons', data: [rings], getPolygon: (polygon: any) => polygon, globeCellSize: cellSize
      } as any,
      onAfterUpdate: ({layer}: any) => {
        const tesselator = layer.state.polygonTesselator;
        const positions: number[][] = Array.from({length: tesselator.instanceCount}, (_, index) =>
          [...tesselator.get('positions').slice(index * 3, index * 3 + 3)]);
        const indices = tesselator.get('indices');
        for (let index = 0; index < tesselator.vertexCount; index += 3) {
          const [a, b, c] = [0, 1, 2].map(corner => positions[indices[index + corner]]);
          const triangleArea =
            Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
          area += triangleArea;
          flat += triangleArea < 1e-9 ? 1 : 0;
          for (const [start, end] of [[a, b], [b, c], [c, a]]) {
            const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
            gaps += positions.filter(([x, y]) => {
              const [startX, startY, endX, endY] = [start[0] - x, start[1] - y, end[0] - x, end[1] - y];
              const distance = Math.abs(startX * endY - endX * startY) / length;
              return distance < 1e-9 && startX * endX + startY * endY < -1e-9;
            }).length;
          }
          const [p, q, r] = [a, b, c].map(position => viewport.projectPosition(position));
          const volume = p[0] * (q[1] * r[2] - q[2] * r[1]) + p[1] * (q[2] * r[0] - q[0] * r[2]) +
            p[2] * (q[0] * r[1] - q[1] * r[0]);
          inward += volume < -1e-6 ? 1 : 0;
        }
      }
    }]
  });
  return {area, inward, flat, gaps};
}

/** The west and the south side, and the tolerance of the area. */
const PLACES: [string, number, number, number][] = [
  ['the north', 1, 41, 0.5],
  ['the south', 1, -49, 0.5],
  ['the equator', -4, -4, 0.5],
  ['longitude 180', 172, 41, 0.5],
  // Web Mercator tiles end at 85.05 degrees. Near a pole, a straight line on the sphere is far from a line
  // of latitude. The holes have an area of 16 and more.
  ['near the north pole', 1, 77, 4],
  ['near the south pole', 1, -85, 4]
];

// The outer box is 8 by 8 degrees.
const HOLES: [string, Box][] = [
  ['no side', [2, 2, 6, 6]],
  ['the west side', [0, 2, 6, 6]],
  ['the east side', [2, 2, 8, 6]],
  ['the south side', [2, 0, 6, 6]],
  ['the north side', [2, 2, 6, 8]],
  ['two sides', [0, 0, 5, 5]]
];

test.each(PLACES)('a hole that touches a side of its polygon stays open on a globe: %s', (_place, x, y, tolerance) => {
  const outer: Box = [x, y, x + 8, y + 8];
  for (const [side, [west, south, east, north]] of HOLES) {
    const hole: Box = [x + west, y + south, x + east, y + north];
    // The two rings have their vertices at different places on the common line.
    const rings = [getRing(outer, 5), getRing(hole, 3)];
    // With cells of 36 and 144 degrees, with the cells of a tile, and with cells of 4 degrees.
    for (const [resolution, cellSize] of [[10, 0], [2.5, 0], [10, 3], [90, 0]]) {
      const {area, inward, flat} = measureTriangles(rings, outer, resolution, cellSize);
      const message = `${side}, resolution ${resolution}, cells of ${cellSize} degrees`;
      // The sides of a triangle are straight on the sphere, and not in longitude and latitude.
      const expected = getArea(outer) - getArea(hole);
      expect(Math.abs(area - expected), message).toBeLessThan(tolerance);
      expect(inward, message).toBe(0);
      // Near a pole, a triangle on a line of latitude can be a correct part of the surface.
      if (Math.abs(y) < 70) expect(flat, message).toBe(0);
    }
  }
});

test.each([
  // The hole has the same shape on both sides of longitude -90: it has no area in one plane of the sphere.
  ['a hole that is symmetric to an axis of the globe', 2.8125, [
    getRing([-91, 66, -89.5, 66.75], 1),
    getRing([-90.25, 66, -89.75, 66.625], 1)
  ]],
  ['a hole at the side of a polygon with a small angle', 11.25, [
    [[4, 51], [6.5, 51.001], [9, 51], [9, 54], [4, 54], [4, 51]],
    [[5, 52], [9, 52], [9, 53.5], [5, 53.5], [5, 52]]
  ]],
  ['a polygon with a triangle on one line of latitude', 5.625, [
    [[3, 54], [5, 53], [4, 52], [3, 53], [2, 52], [1, 53], [3, 54]],
    [[2.5, 53.25], [3.5, 53.25], [3.5, 53.5], [2.5, 53.5], [2.5, 53.25]]
  ]]
])('%s has correct triangles on a globe', (_name, cellSize, rings) => {
  const outer = rings[0];
  const {area, inward, flat, gaps} = measureTriangles(rings, outer[0] as any, 10, cellSize);
  const expected = getRingArea(outer) - getRingArea(rings[1]);
  expect(Math.abs(area - expected)).toBeLessThan(expected * 0.01);
  expect({inward, flat, gaps}).toEqual({inward: 0, flat: 0, gaps: 0});
});

// deck.gl draws the next polygon correctly.
test('a globe draws a thin polygon that turns over on the sphere', () => {
  const triangle = [[1, 46], [6, 46.06], [3, 46.04], [1, 46]];
  const {area, inward} = measureTriangles([triangle], [1, 46, 6, 46.06], 10, 0);
  expect(area).toBeGreaterThan(0.03);
  expect(inward).toBe(0);
});

test('the triangles have the vertices on the side of a tile, as the triangles of the next tile', () => {
  const outer = getRing([0, 40, 8, 48], 4);
  const hole = getRing([2, 42, 8, 46], 1);
  const viewport = new GlobeViewport({width: 256, height: 256, longitude: 0, latitude: 40, zoom: 3});
  const positions = [...outer, ...hole].flat();
  const polygon = {positions, holeIndices: [outer.length * 2]};
  const triangles = getCorrectedTriangles(polygon, 2, [], position => viewport.projectPosition(position))!;
  const used = new Set(triangles.map(index => `${positions[2 * index]},${positions[2 * index + 1]}`));
  // The hole takes the place of the vertex at 8,44.
  const expected = outer.map(position => position.join()).filter(position => position !== '8,44');
  expect(expected.filter(position => !used.has(position))).toEqual([]);
});

// On the sphere, the straight line from the first to the third vertex goes to the north of the second one, and
// to the south of it in longitude and latitude. The rings have the largest area in another plane than the one
// that deck.gl uses.
test('correct triangles of deck.gl stay when they cross in longitude and latitude', () => {
  const rings = [
    [[0, 43.5], [2.5, 43.51], [5, 43.5], [5, 44.5], [0, 44.5], [0, 43.5]],
    getRing([3.5, 43.75, 4, 44], 1),
    getRing([0.5, 43.75, 1, 44], 1)
  ];
  const box: Box = [0, 43, 20, 47];
  const expected = measureTriangles(rings, box, 32, 0, SolidPolygonLayer);
  const {area} = measureTriangles(rings, box, 32, 0);
  // Triangles that cross cover more than the polygon. New triangles would cover the area of the polygon.
  const [outerArea, ...holeAreas] = rings.map(getRingArea);
  const polygonArea = holeAreas.reduce((sum, holeArea) => sum - holeArea, outerArea);
  expect(expected.area - polygonArea).toBeGreaterThan(1e-3);
  expect(area).toBeCloseTo(expected.area, 9);
});
