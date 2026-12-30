// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {DrapedPathLayer, DrapedPolygonLayer} from '../src/draped-geometry';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {ProjectedBitmapLayer} from '../src/projected-bitmap-layer';

/** The props of `TerrainEffect` for a draped layer in a pass of the view, and in the pass of a cover. */
const VIEW = {dummyHeightMap: {}, terrainSkipRender: true};
const COVER = {dummyHeightMap: {}, terrainSkipRender: false};

/** How often deck.gl draws a layer in passes with these props. A pass can have no props of the effects. */
function countDraws(layer: Layer, passes: (object | undefined)[]): number[] {
  const drawLayer = vi.spyOn(Layer.prototype, '_drawLayer').mockImplementation(() => {});
  return passes.map(terrain => {
    drawLayer.mockClear();
    layer._drawLayer({shaderModuleProps: terrain ? {terrain} : {}} as Parameters<Layer['_drawLayer']>[0]);
    return drawLayer.mock.calls.length;
  });
}

const createLayer = (LayerClass: new (props: any) => Layer, terrainDrawMode?: string, props: object = {}) =>
  Object.assign(new LayerClass({id: 'test', ...props}), {
    context: {viewport: {id: 'map'}},
    state: {terrainDrawMode} as Record<string, unknown>
  });

afterEach(() => vi.restoreAllMocks());

describe('layers on a terrain', () => {
  test.each([
    ['DrapedPathLayer', DrapedPathLayer],
    ['DrapedPolygonLayer', DrapedPolygonLayer],
    ['FillOutlineLayer', FillOutlineLayer],
    ['ProjectedBitmapLayer', ProjectedBitmapLayer]
  ])('draws a draped %s in the covers only', (_name, LayerClass) => {
    const pick = {...VIEW, isPicking: true};
    const pickingCover = {...COVER, isPickingCover: true};
    const passes = [COVER, VIEW, VIEW, pickingCover, pick, COVER];
    expect(countDraws(createLayer(LayerClass, 'drape'), passes)).toEqual([1, 0, 0, 1, 0, 1]);
  });

  test('a layer draws in the view until a cover has drawn it', () => {
    const passes = [undefined, VIEW, VIEW, undefined, COVER, VIEW];
    expect(countDraws(createLayer(DrapedPolygonLayer, 'drape'), passes)).toEqual([1, 1, 1, 1, 1, 0]);
    // `TerrainEffect` gives a mask only the dummy texture.
    const mask = {dummyHeightMap: {}};
    expect(countDraws(createLayer(DrapedPolygonLayer, 'drape'), [mask, VIEW])).toEqual([1, 1]);
  });

  test('a raster tile draws in the view until it has faded in', () => {
    const fade = {start: 0, parent: null};
    const refinements = new Map([['map', {getFade: () => fade}]]);
    const layer = createLayer(ProjectedBitmapLayer, 'drape', {tile: {}, rasterTileViews: {refinements}});
    expect(countDraws(layer, [COVER, VIEW, VIEW])).toEqual([1, 1, 1]);
    layer.state.drawnRasterFades = new Map([['map', {fade, isFinished: true}]]);
    expect(countDraws(layer, [VIEW, COVER, VIEW])).toEqual([0, 1, 0]);
  });

  test('a layer draws again when the style loses its terrain', () => {
    const layer = createLayer(DrapedPolygonLayer, 'drape');
    expect(countDraws(layer, [COVER, VIEW])).toEqual([1, 0]);
    // `TerrainEffect` gives no props without a terrain.
    delete layer.state.terrainDrawMode;
    expect(countDraws(layer, [undefined])).toEqual([1]);
  });

  test('a pass without the props of the effects draws what the last pass drew', () => {
    const passes = [COVER, undefined, VIEW, undefined, {}, COVER, undefined];
    expect(countDraws(createLayer(DrapedPolygonLayer, 'drape'), passes)).toEqual([1, 1, 0, 0, 0, 1, 1]);
  });

  test('draws a layer that the terrain does not hide', () => {
    const passes = [COVER, VIEW, undefined];
    expect(countDraws(createLayer(DrapedPolygonLayer), passes)).toEqual([1, 1, 1]);
    expect(countDraws(createLayer(DrapedPolygonLayer, 'offset'), passes)).toEqual([1, 1, 1]);
    // The layer is a surface too, and shows its cover.
    const surface = {...VIEW, terrainCover: {}};
    expect(countDraws(createLayer(DrapedPolygonLayer, 'drape'), [COVER, surface, undefined])).toEqual([1, 1, 1]);
  });
});
