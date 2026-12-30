// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {WebMercatorViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {WorldBackgroundLayer} from '../src/world-background-layer';

test.each(['webgl', 'webgpu'])('the corners of the background stay near the view on %s', type => {
  const layer: any = new WorldBackgroundLayer({id: 'background', data: []});
  layer.state = {};
  layer.context = {
    device: {type},
    viewport: new WebMercatorViewport({width: 512, height: 512}),
    defaultShaderModules: [],
    defaultShaderPlugins: []
  };
  const shaders = layer.getShaders('top');
  const source: string = type === 'webgpu' ? shaders.source : shaders.vs;
  // After the projection, and before the extensions read the position.
  const move = source.lastIndexOf('clamp(geometry.position.xy, center - reach, center + reach)');
  expect(source.lastIndexOf('project_position_to_clipspace')).toBeLessThan(move);
  expect(source.lastIndexOf('DECKGL_FILTER_GL_POSITION')).toBeGreaterThan(move);
});
