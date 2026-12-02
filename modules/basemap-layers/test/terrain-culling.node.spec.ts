// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import type {FilterContext} from '@deck.gl/core';
import {getTerrainFilterContext, isTerrainTileInCullRect} from '../src/terrain-culling';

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
