// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {_GlobeViewport as GlobeViewport, WebMercatorViewport} from '@deck.gl/core';
import type {FilterContext} from '@deck.gl/core';
import {getTerrainFilterContext, isTerrainTileInCullRect} from '../src/terrain-culling';

/** The signed volume between three vectors. */
const getVolume = ([ax, ay, az]: number[], [bx, by, bz]: number[], [cx, cy, cz]: number[]) =>
  (ay * bz - az * by) * cx + (az * bx - ax * bz) * cy + (ax * by - ay * bx) * cz;

/** Pitched toward the north at Mount Rainier. */
const VIEWPORT = new WebMercatorViewport({
  width: 256,
  height: 256,
  longitude: -121.8,
  latitude: 46.8,
  zoom: 11,
  pitch: 60
});

/** The pick rectangle of one pixel in the upper half of the view. */
const CULL_RECT = {x: 128, y: 64, width: 1, height: 1};

/** A box of 0.01 degrees around a point, from `minZ` to `maxZ` meters. */
function boxAround([lng, lat]: number[], minZ: number, maxZ: number): [number[], number[]] {
  return [
    [lng - 0.005, lat - 0.005, minZ],
    [lng + 0.005, lat + 0.005, maxZ]
  ];
}

describe('getTerrainFilterContext', () => {
  test('a cover shows the tiles of the first view of the deck, also when this view gets another id', () => {
    const getView = (id: string) => new WebMercatorViewport({width: 64, height: 64, zoom: 3, id});
    const layer = {
      state: {terrainDrawMode: 'drape'},
      context: {layerManager: {getViewports: () => [getView('new'), getView('other')]}}
    };
    const getViewId = (renderPass?: string) =>
      getTerrainFilterContext({layer, viewport: getView('old'), renderPass} as any).viewport.id;
    expect(getViewId('terrain-cover-dem')).toBe('new');
    expect(getViewId('terrain-cover-picking-dem')).toBe('new');
    expect(getViewId('screen')).toBe('old');
    expect(getViewId()).toBe('old');
  });
});

describe('isTerrainTileInCullRect', () => {
  test('keeps a raised tile that shows at the pixel', () => {
    // The pixel's ray meets 3000 m south of where it meets elevation 0.
    const raised = VIEWPORT.unproject([128, 64], {targetZ: 3000});
    const ground = VIEWPORT.unproject([128, 64], {targetZ: 0});
    expect(Math.abs(raised[1] - ground[1])).toBeGreaterThan(0.05);
    expect(isTerrainTileInCullRect(VIEWPORT, CULL_RECT, boxAround(raised, 2900, 3100))).toBe(true);
    // At elevation 0, as deck.gl tests a tile without `zRange`, the same tile is culled.
    expect(isTerrainTileInCullRect(VIEWPORT, CULL_RECT, boxAround(raised, 0, 0))).toBe(false);
  });

  test('culls a tile far from the pixel', () => {
    const raised = VIEWPORT.unproject([128, 64], {targetZ: 3000});
    const far = [raised[0] + 0.2, raised[1]];
    expect(isTerrainTileInCullRect(VIEWPORT, CULL_RECT, boxAround(far, 0, 4000))).toBe(false);
  });

  test.each([0, 90, -90, 180])('tests each copy of the world of a repeated map, bearing %s', bearing => {
    const viewport = new WebMercatorViewport({
      width: 256,
      height: 256,
      longitude: 179.9,
      latitude: 0,
      zoom: 9,
      pitch: 60,
      bearing,
      repeat: true
    });
    // On both sides of the antimeridian.
    const pixels = [
      [8, 140],
      [248, 140],
      [128, 248],
      [128, 60]
    ];
    const longitudes = pixels.map(pixel => viewport.unproject(pixel)[0]);
    expect(Math.max(...longitudes)).toBeGreaterThan(180);
    for (const [x, y] of pixels) {
      const [longitude, latitude] = viewport.unproject([x, y], {targetZ: 1000});
      const tileLongitude = longitude > 180 ? longitude - 360 : longitude;
      const isKept = (box: [number[], number[]]) =>
        isTerrainTileInCullRect(viewport, {x, y, width: 1, height: 1}, box);
      expect(isKept(boxAround([tileLongitude, latitude], 900, 1100))).toBe(true);
      expect(isKept(boxAround([tileLongitude, latitude + 1], 900, 1100))).toBe(false);
      expect(isKept(boxAround([tileLongitude > 0 ? 170 : -170, latitude], 900, 1100))).toBe(false);
    }
  });

  test.each([
    ['east', 179.95, 90],
    ['west', -179.95, -90]
  ])('tests a globe on both sides of longitude 180: looks %s', (_name, longitude, bearing) => {
    const viewport = new GlobeViewport({
      width: 512,
      height: 512,
      longitude,
      latitude: 0.17,
      zoom: 10,
      pitch: 75,
      bearing
    });
    const pixel = {x: 256, y: 256, width: 1, height: 1};
    // The ray enters the heights of a tile of zoom 10 before longitude 180, and leaves them behind it.
    const heights = [12_000, -7800];
    const [first, last] = heights.map(targetZ => viewport.unproject([256, 256], {targetZ})[0]);
    expect([Math.sign(first), Math.sign(last)]).toEqual([Math.sign(longitude), -Math.sign(longitude)]);
    const isKept = (west: number) =>
      isTerrainTileInCullRect(viewport, pixel, [[west, 0, heights[1]], [west + 0.3516, 0.3516, heights[0]]]);
    // The last tile, the first one, and tiles far from longitude 180
    expect([179.6484, -180, 170, -170, 0].map(isKept)).toEqual([true, true, false, false, false]);
  });

  test('keeps the tiles of a ray that goes around a pole of a globe', () => {
    const viewport = new GlobeViewport({
      width: 512,
      height: 512,
      longitude: 30,
      latitude: 84,
      zoom: 2,
      pitch: 40
    });
    // From sea level to the end of the skirt, the longitude changes by more than the width of a tile of zoom 2.
    const heights = [0, -2_000_000];
    const [first, last] = heights.map(targetZ => viewport.unproject([176, 208], {targetZ})[0]);
    expect(first).toBeCloseTo(11.8, 1);
    expect(last).toBeCloseTo(-137.4, 0);
    const isKept = (west: number) =>
      isTerrainTileInCullRect(viewport, {x: 176, y: 208, width: 1, height: 1}, [[west, 66.5133, heights[1]], [west + 90, 85.0511, heights[0]]]);
    expect([-180, -90, 0, 90].map(isKept)).toEqual([true, true, true, false]);
  });

  test('keeps the tiles at the edge of the world for a pixel at a pole of a globe', () => {
    for (const side of [1, -1]) {
      const viewport = new GlobeViewport({width: 256, height: 256, longitude: 20, latitude: side * 88, zoom: 3});
      const isKept = (west: number, latitudes: [number, number]) => {
        const [south, north] = latitudes.map(latitude => side * latitude).sort((a, b) => a - b);
        const box: [number[], number[]] = [[west, south, -1_000_000], [west + 45, north, 0]];
        return isTerrainTileInCullRect(viewport, {x: 128, y: 128, width: 1, height: 1}, box);
      };
      const edge = 85.0511287798066;
      expect([0, 45, 135, -90].map(west => isKept(west, [79.1713, edge]))).toEqual([true, false, false, false]);
      expect(isKept(0, [66.5133, 79.1713])).toBe(false);
    }
  });

  test.each([0, -3000, 3000])(
    'keeps a tile at the edge of the world whose flat face to the pole is at a pixel: from %d m',
    height => {
      const viewport = new GlobeViewport({width: 512, height: 512, longitude: 0, latitude: 87.5, zoom: 12, bearing: 90});
      const fromCamera = (position: number[]) =>
        viewport.projectPosition(position).map((value, axis) => value - viewport.cameraPosition[axis]);
      let tested = 0;
      // The tiles of the first row at level 11, whose skirts are 3,914 m long
      for (let column = 1020; column < 1028; column++) {
        const [west, east] = [column, column + 1].map(x => (360 * x) / 2048 - 180);
        const box: [number[], number[]] = [
          [west, 85.0359, Math.min(height, 0) - 3914],
          [east, 85.05113, height]
        ];
        const face = [[west, 85.05113, height], [east, 85.05113, height], [0, 90, 0]].map(fromCamera);
        for (let x = 8; x < 512; x += 16) {
          for (let y = 8; y < 512; y += 16) {
            // The ray of the pixel goes through the face if it is on the same side of all three sides.
            const ray = fromCamera([...viewport.unproject([x, y]), 0]);
            const sides = face.map((corner, index) => getVolume(corner, face[(index + 1) % 3], ray));
            if (Math.min(...sides) < 0 && Math.max(...sides) > 0) continue;
            tested++;
            const isKept = isTerrainTileInCullRect(viewport, {x, y, width: 1, height: 1}, box);
            expect(isKept, `the tile 11/${column}/0 at the pixel ${x}, ${y}`).toBe(true);
          }
        }
      }
      expect(tested).toBeGreaterThan(900);
    }
  );

  test('keeps a high tile where it is drawn at a high latitude', () => {
    const viewport = new WebMercatorViewport({
      width: 1024,
      height: 1024,
      longitude: 0,
      latitude: 70,
      zoom: 8,
      pitch: 60
    });
    // The tile 8/128/54, a plateau at 8000 m. At the scale of the view's center, its northern edge
    // would be three pixels lower.
    const box: [number[], number[]] = [[0, 71.0741, -30_000], [1.40625, 71.5249, 8000]];
    expect(viewport.project([0.1, 71.5249, 8000])[1]).toBeCloseTo(36.6, 1);
    const isKept = (y: number) => isTerrainTileInCullRect(viewport, {x: 520, y, width: 1, height: 1}, box);
    expect([30, 37, 38, 45].map(isKept)).toEqual([false, true, true, true]);
  });

  test('keeps a tile for a pixel above the horizon', () => {
    const viewport = new WebMercatorViewport({
      width: 256,
      height: 256,
      longitude: -121.8,
      latitude: 46.8,
      zoom: 11,
      pitch: 85
    });
    // The ray of the top pixel goes up: it meets elevation 0 behind the camera.
    const behind = viewport.unproject([128, 0], {targetZ: 0});
    expect(behind[1]).toBeLessThan(46.8);
    const far = [-121.8, 47.5];
    expect(isTerrainTileInCullRect(viewport, {x: 128, y: 0, width: 1, height: 1}, boxAround(far, 0, 0))).toBe(
      true
    );
  });
});

describe('getTerrainFilterContext', () => {
  const context = (state: object | undefined, cullRect = CULL_RECT) =>
    ({layer: {state, props: {}}, viewport: VIEWPORT, isPicking: true, renderPass: 'picking', cullRect}) as unknown as FilterContext;

  test('removes the pick rectangle for a layer on the terrain', () => {
    for (const terrainDrawMode of ['drape', 'offset']) {
      const input = context({terrainDrawMode});
      const output = getTerrainFilterContext(input);
      expect(output.cullRect).toBeUndefined();
      expect(output.layer).toBe(input.layer);
      // The context of deck.gl is not changed.
      expect(input.cullRect).toBe(CULL_RECT);
    }
  });

  test('keeps the context of other layers', () => {
    const input = context({});
    expect(getTerrainFilterContext(input)).toBe(input);
    const noState = context(undefined);
    expect(getTerrainFilterContext(noState)).toBe(noState);
    const noRect = context({terrainDrawMode: 'drape'}, null as any);
    expect(getTerrainFilterContext(noRect)).toBe(noRect);
  });
});
