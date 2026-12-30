// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test, vi} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {testLayerAsync} from '@deck.gl/test-utils/vitest';
import {BasemapLayer} from '../src/basemap-layer';

const STYLE = {
  version: 8,
  sources: {},
  layers: [
    {
      id: 'bg',
      type: 'background',
      paint: {'background-color': ['interpolate', ['linear'], ['zoom'], 7, '#ff0000', 8, '#0000ff']}
    },
    {id: 'bg-late', type: 'background', minzoom: 7.5, paint: {'background-color': '#00ff00'}}
  ]
};

function viewportAt(zoom: number) {
  return new WebMercatorViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom});
}

function backgroundIds(subLayers: {id: string}[]): string[] {
  return subLayers.map(layer => layer.id.replace('basemap-', '')).sort();
}

/** The color of a background, 0 to 1, at the zoom at which its layer was made. */
function getGeneratedColor(subLayers: any[], id: string) {
  const {getFillColor, paintTintAtZoom, zoomPaintGeneration} = subLayers.find(
    layer => layer.id === `basemap-${id}`
  ).props;
  expect(getFillColor).toEqual([255, 255, 255, 255]);
  return paintTintAtZoom(zoomPaintGeneration.zoom);
}

describe('BasemapLayer zoom lifecycle', () => {
  test('regenerates sublayers at zoom steps and at fractional minzoom, not in between', async () => {
    const renderCounts: number[] = [];
    await testLayerAsync({
      // `testLayerAsync` waits for `isLoaded`, which is false until the style resolves.
      Layer: BasemapLayer,
      createSpy: (obj: any, method: string) => vi.spyOn(obj, method),
      resetSpy: spy => {
        if ('mockClear' in spy && typeof spy.mockClear === 'function') spy.mockClear();
      },
      onError: error => {
        throw error;
      },
      spies: ['renderLayers'],
      testCases: [
        {
          title: 'z7.2: below the 7.5 minzoom; color of zoom 7.2',
          props: {id: 'basemap', style: STYLE},
          viewport: viewportAt(7.2),
          onAfterUpdate: ({layer, subLayers}) => {
            if (!layer.isLoaded) return;
            expect(backgroundIds(subLayers)).toEqual(['bg']);
            const [red, , blue] = getGeneratedColor(subLayers, 'bg');
            expect(red).toBeCloseTo(0.8, 6);
            expect(blue).toBeCloseTo(0.2, 6);
          }
        },
        {
          title: 'z7.9: crossing the fractional minzoom regenerates; color of zoom 7.9',
          viewport: viewportAt(7.9),
          onAfterUpdate: ({subLayers}) => {
            expect(backgroundIds(subLayers)).toEqual(['bg', 'bg-late']);
            const [red, , blue] = getGeneratedColor(subLayers, 'bg');
            expect(red).toBeLessThan(1);
            expect(blue).toBeGreaterThan(0);
          }
        },
        {
          title: 'z8.05: crossing an integer zoom re-evaluates at zoom 8',
          viewport: viewportAt(8.05),
          onAfterUpdate: ({subLayers}) => {
            expect(getGeneratedColor(subLayers, 'bg')).toEqual([0, 0, 1, 1]);
          }
        },
        {
          title: 'z8.2: same zoom step, no regeneration',
          viewport: viewportAt(8.2),
          onAfterUpdate: ({spies}) => {
            renderCounts.push(spies.renderLayers.mock?.calls.length ?? 0);
          }
        }
      ]
    });
    expect(renderCounts).toEqual([0]);
  });
});
