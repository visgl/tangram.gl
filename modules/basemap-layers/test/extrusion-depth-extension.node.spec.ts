// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerDrawOptions} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {ExtrusionDepthExtension, groupExtrusions} from '../src/extrusion-depth-extension';

// How the extension draws the extrusions of a style layer, without a GPU. `extrusion-opacity-tests.ts`
// tests the pixels.

/** An extrusion in one tile. deck.gl calls `_drawLayer` to draw it. */
function createExtrusion(opacity: number) {
  const layer = {
    props: {opacity, extrusionGroup: 'building', operation: 'draw', visible: true},
    internalState: {},
    isCoordinateSystemLoaded: true,
    parent: null,
    _drawLayer: vi.fn()
  };
  return layer as typeof layer & Layer;
}

/** Draws the colors of an extrusion, and returns the GPU parameters that the extension sets. */
function draw(layer: Layer, renderPass: object, viewport: object, parameters = {}) {
  const options = {
    renderPass,
    context: {viewport},
    shaderModuleProps: {project: {viewport}},
    parameters
  } as unknown as LayerDrawOptions;
  new ExtrusionDepthExtension().draw.call(layer as any, options);
  return options.modelDrawOptions?.pipelineParameters;
}

describe('the depth pass of translucent extrusions', () => {
  test('draws the extrusions in all tiles before the first color', () => {
    const tiles = [createExtrusion(0.5), createExtrusion(0.5)];
    groupExtrusions(tiles);
    const renderPass = {};
    const viewport = {};
    for (const tile of tiles) {
      expect(draw(tile, renderPass, viewport)).toMatchObject({depthCompare: 'less', depthBias: -4});
    }
    for (const {_drawLayer} of tiles) {
      expect(_drawLayer).toHaveBeenCalledTimes(1);
      expect(_drawLayer.mock.lastCall![0].parameters).toMatchObject({colorMask: 0, depthBias: 0});
    }
  });

  test('leaves out the tiles whose opacity is still 0', () => {
    // An opacity that changes with the zoom can reach the tiles in different frames.
    const [visible, invisible] = [createExtrusion(0.5), createExtrusion(0)];
    groupExtrusions([invisible, visible]);
    const renderPass = {};
    const viewport = {};
    expect(draw(invisible, renderPass, viewport)).toEqual({depthWriteEnabled: false});
    draw(visible, renderPass, viewport);
    expect(visible._drawLayer).toHaveBeenCalledTimes(1);
    expect(invisible._drawLayer).not.toHaveBeenCalled();
  });

  test('moves the extrusions of the next view in the same render pass closer', () => {
    // Views that cover each other keep the depth: the same surfaces must draw again.
    const layer = createExtrusion(0.5);
    groupExtrusions([layer]);
    const renderPass = {};
    expect(draw(layer, renderPass, {id: 'first'})).toMatchObject({depthBias: -4});
    expect(draw(layer, renderPass, {id: 'second'})).toMatchObject({depthBias: -8});
    expect(draw(layer, {}, {id: 'first'})).toMatchObject({depthBias: -4});
  });

  test('keeps the parameters of a mask, which has no depth test', () => {
    const layer = createExtrusion(0.5);
    groupExtrusions([layer]);
    expect(draw(layer, {}, {}, {depthCompare: 'always'})).toBeUndefined();
    expect(layer._drawLayer).not.toHaveBeenCalled();
  });
});
