// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {PathLayer, SolidPolygonLayer} from '@deck.gl/layers';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer, DrapedPolygonLayer, skipsDrapedGeometry} from '../src/draped-geometry';
import {FillOutlineLayer} from '../src/fill-outline-layer';

type DrawOptions = Parameters<Layer['draw']>[0];
function testLayer(type = 'webgl', terrainDrawMode = 'drape') {
  return Object.assign(new PathLayer({id: 'test'}), {
    context: {device: {type}},
    state: {terrainDrawMode}
  });
}
const layer = testLayer();

function options(
  terrain = {},
  framebuffer: {handle: unknown} | null = null,
  picking = false
): DrawOptions {
  return {
    renderPass: {props: {framebuffer}},
    shaderModuleProps: {
      terrain: {dummyHeightMap: {}, terrainSkipRender: true, ...terrain},
      picking: {isActive: picking}
    }
  } as DrawOptions;
}

afterEach(() => vi.restoreAllMocks());

describe('draped vector geometry', () => {
  test('skips only a default framebuffer with the terrain skip flag', () => {
    expect(skipsDrapedGeometry(layer, options())).toBe(true);
    expect(skipsDrapedGeometry(layer, options({}, {handle: null}))).toBe(true);
    expect(skipsDrapedGeometry(layer, options({}, {handle: {}}))).toBe(false);
    expect(skipsDrapedGeometry(layer, options({}, null, true))).toBe(false);
    expect(skipsDrapedGeometry(layer, options({dummyHeightMap: null}))).toBe(false);
    expect(skipsDrapedGeometry(layer, options({terrainSkipRender: false}))).toBe(false);
    expect(skipsDrapedGeometry(layer, {shaderModuleProps: {}} as DrawOptions)).toBe(false);
    expect(skipsDrapedGeometry(testLayer('webgl', 'offset'), options())).toBe(false);
    expect(skipsDrapedGeometry(testLayer('webgpu'), options())).toBe(false);
  });

  test.each(['isPicking', 'isPickingCover', 'terrainCover', 'drawToTerrainHeightMap', 'useTerrainHeightMap'])(
    'draws when the terrain pass sets %s',
    flag => expect(skipsDrapedGeometry(layer, options({[flag]: true}))).toBe(false)
  );

  test.each([
    [DrapedPathLayer.prototype, PathLayer.prototype],
    [DrapedPolygonLayer.prototype, SolidPolygonLayer.prototype],
    [FillOutlineLayer.prototype, PathLayer.prototype]
  ] as const)('preserves the normal draw path for the next cover pass', (leaf, primitive) => {
    const draw = vi.spyOn(primitive, 'draw').mockImplementation(() => {});
    const render = leaf.draw.bind(layer as never);
    render(options());
    expect(draw).not.toHaveBeenCalled();
    const cover = options({terrainSkipRender: false}, {handle: {}});
    render(cover);
    expect(draw).toHaveBeenCalledExactlyOnceWith(cover);
  });
});
