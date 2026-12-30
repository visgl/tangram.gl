// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {WebMercatorViewport, _GlobeViewport as GlobeViewport} from '@deck.gl/core';
// MapLibre GL JS's own function, from the source its package ships, to compare against.
import {pathSlicedToLongestUnoccluded} from '@maplibre-test/projection';
import {getGlobePath, getGlobePlanePoint, getGlobePlaneZoom} from '../src/globe-line-glyph-extension';

const VIEW = {width: 400, height: 400, longitude: 20, latitude: 30, zoom: 1.5};
const globe = new GlobeViewport(VIEW);

/** A place in common space on the globe, `x` pixels east and `y` south of a place on a map at `zoom`. */
function getPointThroughMap(
  position: number[],
  [x, y]: readonly [number, number],
  zoom: number
): number[] {
  const [longitude, latitude] = position;
  const map = new WebMercatorViewport({width: 400, height: 400, longitude, latitude, zoom});
  return globe.projectPosition([...map.unproject([200 + x, 200 + y]), 0]);
}

describe('getGlobePlaneZoom', () => {
  test.each([0, 30, -72])('has the scale of the globe at latitude %i', latitude => {
    const zoom = getGlobePlaneZoom(globe.projectPosition([50, latitude, 0]), globe.scale);
    // One degree to the east, in pixels of the globe and of the map.
    const start = globe.projectPosition([50, latitude, 0]);
    const end = globe.projectPosition([50.001, latitude, 0]);
    const distance = Math.hypot(...end.map((value, k) => value - start[k])) * globe.scale * 1000;
    expect(distance).toBeCloseTo((512 * 2 ** zoom) / 360, 4);
  });

  test.each([89.9, 90, -90])('has a limit at latitude %d, where `*-translate` can move a label', latitude => {
    const anchor = globe.projectPosition([30, latitude, 0]);
    const zoom = getGlobePlaneZoom(anchor, globe.scale);
    expect(zoom).toBeCloseTo(getGlobePlaneZoom(globe.projectPosition([0, 89.6, 0]), globe.scale), 6);
    expect(zoom).toBeLessThan(getGlobePlaneZoom(globe.projectPosition([0, 89.4, 0]), globe.scale));
    const points = getGlobePath(anchor, [-1e5, 0, 0, 0, 40, 1e5], zoom, () => false);
    expect(points.length).toBeLessThan(600);
    // All points are on the sphere.
    for (const point of points) {
      expect(Math.hypot(...point)).toBeCloseTo(256, 6);
    }
  });
});

describe('getGlobePlanePoint', () => {
  test.each([
    [[0, 0], 2],
    [[-100, 45], 1],
    [[170, -80], 0.4]
  ])('takes the map around %j at zoom %d to the globe', (position, zoom) => {
    const common = globe.projectPosition([...position, 0]);
    for (const offset of [
      [0, 0],
      [100, 0],
      [0, 100],
      [-60, -90],
      [300, 40]
    ] as [number, number][]) {
      const point = getGlobePlanePoint(common, offset, zoom);
      const expected = getPointThroughMap(position, offset, zoom);
      point.forEach((value, k) => expect(value).toBeCloseTo(expected[k], 6));
    }
  });
});

describe('getGlobePath', () => {
  const anchor = globe.projectPosition([0, 0, 0]);
  /** Points with a negative `x` are behind the horizon: the part of the globe west of the anchor. */
  const isWest = (x: number) => x < 0;

  test('has the vertices of the path, and points between them on the globe', () => {
    const path = [-100, 0, 0, 0, 40, -30];
    const points = getGlobePath(anchor, path, 0.5, () => false);
    for (let i = 0; i < path.length; i += 2) {
      const vertex = getGlobePlanePoint(anchor, [path[i], path[i + 1]], 0.5);
      expect(points).toContainEqual(vertex);
    }
    // No straight part is more than 0.25 pixels from the curve on the globe.
    const radius = Math.hypot(...anchor);
    const scale = 2 ** 0.5 / Math.PI;
    for (let i = 1; i < points.length; i++) {
      const middle = points[i].map((value, k) => (value + points[i - 1][k]) / 2);
      expect((radius - Math.hypot(...middle)) * scale).toBeLessThan(0.251);
    }
    // A short path has no more points.
    expect(getGlobePath(anchor, [0, 0, 5, 0], 0.5, () => false)).toHaveLength(2);
  });

  test('keeps the longest part before the horizon, as MapLibre GL JS', () => {
    const paths = [
      [-50, 0, -20, 0, 20, 0, 50, 0],
      [10, 0, -10, 0, 20, 0, 30, 0, 40, 0],
      [10, 0, 20, 0, 30, 0, -10, 0, 40, 0],
      [10, 0, 20, 0, -10, 0, 40, 0, 50, 0],
      [-10, 0, -20, 0]
    ];
    for (const path of paths) {
      // A large map: there are no points between the vertices.
      const zoom = 8;
      const vertices = Array.from({length: path.length / 2}, (_, i) => {
        const point = getGlobePlanePoint(anchor, [path[i * 2], path[i * 2 + 1]], zoom);
        return {point, isOccluded: isWest(point[0])};
      });
      expect(getGlobePath(anchor, path, zoom, isWest)).toEqual(
        pathSlicedToLongestUnoccluded(vertices).map(({point}) => point)
      );
    }
  });
});
