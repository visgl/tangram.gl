// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {
  FirstPersonViewport,
  _GlobeViewport as GlobeViewport,
  WebMercatorViewport,
  type Viewport
} from '@deck.gl/core';
import {lngLatToWorld, worldToLngLat} from '@math.gl/geospatial/web-mercator';
import {isCircleTileInCullRect} from '../src/circle-culling';

const SIZE = 512;
const VIEW = {width: SIZE, height: SIZE, longitude: 10, latitude: 45};
const FIRST_PERSON_VIEW = {...VIEW, position: [0, 0, 500] as [number, number, number], focalDistance: 100, far: 1e5};

/** Views with the level of the tiles that they show. */
const VIEWS: {name: string; viewport: Viewport; level: number}[] = [
  {name: 'a map', viewport: new WebMercatorViewport({...VIEW, zoom: 6.4}), level: 6},
  {
    name: 'a pitched map',
    viewport: new WebMercatorViewport({...VIEW, zoom: 6.4, pitch: 60, bearing: 30}),
    level: 6
  },
  {name: 'a map with a high pitch', viewport: new WebMercatorViewport({...VIEW, zoom: 6.4, pitch: 80}), level: 6},
  {
    name: 'a repeated map',
    viewport: new WebMercatorViewport({...VIEW, longitude: 179, zoom: 3, repeat: true}),
    level: 3
  },
  {name: 'a globe', viewport: new GlobeViewport({...VIEW, zoom: 3.4}), level: 3},
  {name: 'a globe with large tiles', viewport: new GlobeViewport({...VIEW, zoom: 1}), level: 1},
  // The sides of the tiles along a parallel are bent the most.
  {name: 'a globe near a pole', viewport: new GlobeViewport({...VIEW, longitude: 45, latitude: 67, zoom: 2}), level: 2},
  {name: 'a globe at a pole', viewport: new GlobeViewport({...VIEW, latitude: 80, zoom: 3.4}), level: 3},
  {name: 'a first-person view down', viewport: new FirstPersonViewport({...FIRST_PERSON_VIEW, pitch: 89.9}), level: 17},
  {name: 'a first-person view', viewport: new FirstPersonViewport({...FIRST_PERSON_VIEW, pitch: 30}), level: 17}
];

/** The bounds of the tiles of `level`. On a high level, only of those around the center of the view. */
function getTiles(level: number) {
  const count = 2 ** level;
  const width = 512 / count;
  const columns = Math.min(count, 64);
  const [firstX, firstY] = lngLatToWorld([VIEW.longitude, VIEW.latitude]).map(value =>
    Math.min(Math.max(Math.floor(value / width) - columns / 2, 0), count - columns)
  );
  return Array.from({length: columns * columns}, (_, index) => {
    const x = firstX + (index % columns);
    const y = firstY + Math.floor(index / columns);
    const [west, south] = worldToLngLat([x * width, y * width]);
    const [east, north] = worldToLngLat([(x + 1) * width, (y + 1) * width]);
    return {west, south, east, north};
  });
}

/** The rectangle of the pick of one pixel. */
function getPickRect([x, y]: number[]) {
  return {x: x - 0.5, y: y - 0.5, width: 1, height: 1};
}

/** The pixel and the clip-space w of a position in common space. */
function projectCommonPosition(viewport: Viewport, [x, y, z]: number[]) {
  const matrix = viewport.viewProjectionMatrix;
  const [clipX, clipY, , w] = [0, 1, 2, 3].map(
    row => matrix[row] * x + matrix[row + 4] * y + matrix[row + 8] * z + matrix[row + 12]
  );
  return {
    w,
    pixel: [viewport.x + ((clipX / w + 1) / 2) * viewport.width, viewport.y + ((1 - clipY / w) / 2) * viewport.height]
  };
}

/** Two directions along the ground at a position in common space. */
function getGroundDirections(viewport: Viewport, position: number[]): number[][] {
  if (!(viewport instanceof GlobeViewport)) {
    return [[1, 0, 0], [0, 1, 0]];
  }
  const [x, y, z] = position.map(value => value / Math.hypot(...position));
  const length = Math.hypot(x, y);
  const east = [-y / length, x / length, 0];
  return [east, [y * east[2] - z * east[1], z * east[0] - x * east[2], x * east[1] - y * east[0]]];
}

/** The pixels at the edge of the circles of `reach` pixels at `center`, for each kind of circle. */
function getEdgePixels(viewport: Viewport, center: number[], reach: number): number[][] {
  const {w, pixel} = projectCommonPosition(viewport, center);
  const {projectionMatrix, focalDistance, scale} = viewport;
  const focalW = projectionMatrix[15] - projectionMatrix[11] * focalDistance;
  if (w <= 0 || pixel.some(value => value < -200 || value > SIZE + 200)) {
    return [];
  }
  const directions = getGroundDirections(viewport, center);
  const pixels: number[][] = [];
  for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 4) {
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    // `circle-pitch-scale: map` and `viewport`.
    for (const size of [reach, (reach * w) / focalW]) {
      // A circle that faces the viewer, and one that lies on the ground.
      const radius = (size * focalW) / w;
      pixels.push([pixel[0] + radius * cos, pixel[1] + radius * sin]);
      const edge = projectCommonPosition(
        viewport,
        center.map((value, axis) => value + (size / scale) * (cos * directions[0][axis] + sin * directions[1][axis]))
      );
      if (edge.w > 0) {
        pixels.push(edge.pixel);
      }
    }
  }
  return pixels;
}

describe('isCircleTileInCullRect', () => {
  test.each(VIEWS)('keeps each tile with a circle at the pixel, on $name', ({viewport, level}) => {
    let tested = 0;
    const culled: unknown[] = [];
    for (const tile of getTiles(level)) {
      const [x0, y0] = lngLatToWorld([tile.west, tile.south]);
      const [x1, y1] = lngLatToWorld([tile.east, tile.north]);
      for (const view of (viewport as any).subViewports || [viewport]) {
        for (let sample = 0; sample < 25; sample++) {
          const [u, v] = [(sample % 5) / 4, Math.floor(sample / 5) / 4];
          const [longitude, latitude] = worldToLngLat([x0 + (x1 - x0) * u, y0 + (y1 - y0) * v]);
          const center = view.projectPosition([longitude, latitude, 0]);
          for (const reach of [5, 40]) {
            for (const pixel of getEdgePixels(view, center, reach)) {
              tested++;
              if (!isCircleTileInCullRect(viewport, getPickRect(pixel), tile, reach)) {
                culled.push({longitude, latitude, pixel, reach});
              }
            }
          }
        }
      }
    }
    expect(tested).toBeGreaterThan(1000);
    expect(culled.length, JSON.stringify(culled[0])).toBe(0);
  });

  test.each([
    {name: 'a map', viewport: new WebMercatorViewport({...VIEW, zoom: 6}), most: 4},
    {name: 'a pitched map', viewport: new WebMercatorViewport({...VIEW, zoom: 6, pitch: 60}), most: 6},
    {name: 'a globe', viewport: new GlobeViewport({...VIEW, zoom: 6}), most: 8}
  ])('culls the tiles away from the pixel, on $name', ({viewport, most}) => {
    const tiles = getTiles(6).filter(({west, south, east, north}) =>
      [[west, south], [east, south], [west, north], [east, north]].every(
        corner => projectCommonPosition(viewport, viewport.projectPosition([...corner, 0])).w > 0.3
      )
    );
    expect(tiles.length).toBeGreaterThan(1000);
    for (const pixel of [[256, 256], [20, 500], [400, 130]]) {
      const kept = tiles.filter(tile => isCircleTileInCullRect(viewport, getPickRect(pixel), tile, 10));
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThanOrEqual(most);
    }
  });

  test('keeps each tile when the size of its circles is not known', () => {
    const {viewport} = VIEWS[0];
    const tiles = getTiles(3);
    expect(tiles.every(tile => isCircleTileInCullRect(viewport, getPickRect([0, 0]), tile, Infinity))).toBe(true);
  });
});
