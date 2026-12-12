// tangram.gl
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterAll, beforeAll, describe, expect, test, vi} from 'vitest';

let getBasemapLayers: typeof import('../src/index.ts').getBasemapLayers;

beforeAll(async () => {
  // The switch reads the page URL when its module loads.
  vi.stubGlobal('location', {search: '?tilezoom'});
  vi.resetModules();
  ({getBasemapLayers} = await import('../src/index.ts'));
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const WIDTH = ['interpolate', ['linear'], ['zoom'], 15, 1, 16, 9];
const ROAD = {id: 'road', type: 'line', source: 'tiles', 'source-layer': 'road', paint: {'line-width': WIDTH}};
const BLURRED = {...ROAD, id: 'blurred', paint: {'line-width': WIDTH, 'line-blur': 1}};

function getTrigger(zoom: number, layers: any[], webgpu = false): unknown {
  const tileLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom,
    webgpu,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://t/{z}/{x}/{y}.mvt']}},
      layers
    } as any
  }).find((layer: any) => layer.id === 'test-tiles');
  return tileLayer.props.updateTriggers.renderSubLayers[0];
}

describe('tile-zoom sublayers', () => {
  test('are not built again within an integer zoom when all paint follows the view zoom', () => {
    expect(getTrigger(15.5, [ROAD])).toBe(getTrigger(15, [ROAD]));
  });

  test('are built again at each style zoom step when paint is kept in attributes', () => {
    expect(getTrigger(15.5, [BLURRED])).not.toBe(getTrigger(15, [BLURRED]));
  });

  test('are built again at each style zoom step on WebGPU, which has no zoom paint texture', () => {
    expect(getTrigger(15.5, [ROAD], true)).not.toBe(getTrigger(15, [ROAD], true));
  });
});
