// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, type Deck, MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, SIZE, createBackendRenderer, pixel} from './backend-paint-tests';

/** A text above the center of the view, and a heatmap below it. */
const STYLE = {
  version: 8,
  sources: {
    text: {type: 'geojson', data: {type: 'Point', coordinates: [0, 5]}},
    heatmap: {type: 'geojson', data: {type: 'Point', coordinates: [0, -5]}}
  },
  layers: [
    {id: 'heatmap', type: 'heatmap', source: 'heatmap', paint: {'heatmap-radius': 14, 'heatmap-intensity': 3}},
    {id: 'text', type: 'symbol', source: 'text', layout: {'text-field': 'HHH', 'text-size': 24}}
  ]
};
const TEXT_AREA = [32, 20, 96, 52];
const HEATMAP_AREA = [48, 78, 80, 108];
/** The places of the text and the heatmap in the second view, which is the lower right quarter. */
const SECOND_TEXT_AREA = [66, 66, 126, 80];
const SECOND_HEATMAP_AREA = [84, 110, 108, 128];

/** The number of pixels in an area whose color is not the color of its first pixel. */
function countDrawnPixels(image: ImageData, [left, top, right, bottom]: number[]): number {
  const background = pixel(image, left, top);
  let count = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      count += Number(pixel(image, x, y).some((value, channel) => Math.abs(value - background[channel]) > 30));
    }
  }
  return count;
}

function countDifferentPixels(image: ImageData, other: ImageData): number {
  let count = 0;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const color = pixel(other, x, y);
      count += Number(pixel(image, x, y).some((value, channel) => value !== color[channel]));
    }
  }
  return count;
}

/** Registers the tests of a basemap in a Deck whose number of views changes, for one GPU backend. */
export function defineViewCountTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: a basemap in a Deck whose number of views changes`, () => {
    test.each([
      ['map', MapView],
      ['globe', GlobeView]
    ])('draws its labels and heatmaps again on a %s', async (mode, View: any) => {
      const views = [
        new View({id: 'first'}),
        new View({id: 'second', x: '50%', y: '50%', width: '50%', height: '50%'})
      ];
      let deck: Deck<any> | null = null;
      /** Draws a new basemap with equal props, as an application makes it in each render. */
      const renderViews = (count: number) => {
        deck?.setProps({views: views.slice(0, count)});
        return render([new BasemapLayer({id: 'basemap', mode, style: STYLE, fontFamily: 'sans-serif'} as any)], {
          view: views[0],
          viewState: {longitude: 0, latitude: 0, zoom: 2},
          update: Boolean(deck),
          inspect: current => {
            deck = current;
          }
        });
      };
      const oneView = await renderViews(1);
      expect(countDrawnPixels(oneView, TEXT_AREA), 'pixels of the text').toBeGreaterThan(50);
      expect(countDrawnPixels(oneView, HEATMAP_AREA), 'pixels of the heatmap').toBeGreaterThan(50);
      const twoViews = await renderViews(2);
      for (const area of [TEXT_AREA, HEATMAP_AREA, SECOND_TEXT_AREA, SECOND_HEATMAP_AREA]) {
        expect(countDrawnPixels(twoViews, area), `pixels in ${area} with two views`).toBeGreaterThan(50);
      }
      expect(countDifferentPixels(await renderViews(1), oneView), 'pixels that differ with one view').toBe(0);
      expect(countDifferentPixels(await renderViews(2), twoViews), 'pixels that differ with two views').toBe(0);
    });
  });
}
