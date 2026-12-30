// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView, type Deck} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';
import {getColorBox} from './covered-box';

/**
 * The tests of labels that read `["feature-state", ...]`, for one GPU backend: a label that is
 * picked gets a state, as an application does it for a hovered label. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const VIEW = {longitude: 45, latitude: 0, zoom: 3};

/** The width of the halo of a hovered label, in pixels. */
const HALO_WIDTH = 4;

const hover = (on: unknown, off: unknown) => [
  'case',
  ['boolean', ['feature-state', 'hover'], false],
  on,
  off
];

/** Two labels, 1 in the west and 2 in the east. Only a hovered one has a halo. */
const STYLE: any = {
  version: 8,
  sources: {
    places: {
      type: 'geojson',
      data: {
        type: 'FeatureCollection',
        features: [-2.7, 2.7].map((offset, index) => ({
          type: 'Feature',
          id: index + 1,
          properties: {name: `Place ${index + 1}`},
          geometry: {type: 'Point', coordinates: [VIEW.longitude + offset, VIEW.latitude]}
        }))
      }
    }
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'labels',
      type: 'symbol',
      source: 'places',
      layout: {'text-field': 'H', 'text-size': 32, 'text-allow-overlap': true},
      paint: {
        'text-color': hover('#ff0000', '#0000ff'),
        'text-halo-color': '#00ff00',
        'text-halo-width': hover(HALO_WIDTH, 0)
      }
    }
  ]
};

const RED = 0;
const GREEN = 1;
const BLUE = 2;

/** The layer that draws the glyphs of the labels. */
function getGlyphLayer(deck: Deck<any>): any {
  const layers: any[] = (deck as any).layerManager.getLayers();
  return layers.find(({id}) => id.endsWith('-text-characters'));
}

/** Registers the tests of labels with feature states for one GPU backend. */
export function defineLabelFeatureStateTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);
  const createLayer = (mode: 'map' | 'globe', hoveredId?: string | number) =>
    new BasemapLayer({
      id: 'basemap',
      mode,
      style: STYLE,
      fontFamily: 'sans-serif',
      pickable: true,
      labelPlacementInterval: 0,
      featureState: hoveredId === undefined ? null : {places: {[hoveredId]: {hover: true}}}
    });

  describe(`${options.deviceType} labels with feature states`, () => {
    test.each(['map', 'globe'] as const)('draws a hovered label in its new paint on a %s', async mode => {
      let hovered: any;
      let glyphs: any;
      let model: unknown;
      const inspect = async (deck: Deck<any>) => {
        glyphs = getGlyphLayer(deck);
        model = glyphs.state.model;
        const [x, y] = deck.getViewports()[0].project([VIEW.longitude + 2.7, VIEW.latitude]);
        const info: any = await deck.pickObjectAsync({x, y, radius: 4});
        hovered = info?.basemapFeature;
      };
      const view = mode === 'map' ? new MapView({id: 'map'}) : new GlobeView({id: 'globe', resolution: 5});
      const before = await render([createLayer(mode)], {view, viewState: VIEW, inspect});
      const [west, east] = [getColorBox(before, BLUE)[0], getColorBox(before, BLUE)[2]];
      expect(west).toBeLessThan(SIZE / 2);
      expect(east).toBeGreaterThan(SIZE / 2);
      expect(getColorBox(before, RED)[0]).toBe(Infinity);
      expect(getColorBox(before, GREEN)[0]).toBe(Infinity);
      expect(hovered).toEqual({
        id: 2,
        source: 'places',
        sourceLayer: undefined,
        styleLayerId: 'labels',
        properties: {name: 'Place 2'}
      });

      const lastModel = model;
      const after = await render([createLayer(mode, hovered.id)], {update: true, inspect});
      const [blue, red, green] = [BLUE, RED, GREEN].map(channel => getColorBox(after, channel));
      // The label in the west stays as it is. The one in the east is red with a green halo.
      expect(blue[0]).toBe(west);
      expect(blue[2]).toBeLessThan(SIZE / 2);
      expect(red[0]).toBeGreaterThan(SIZE / 2);
      expect(Math.abs(red[2] - east)).toBeLessThan(1);
      const widths = [red[0] - green[0], red[1] - green[1], green[2] - red[2], green[3] - red[3]];
      widths.forEach(width => expect(Math.abs(width - HALO_WIDTH), String(widths)).toBeLessThan(1));
      // The same model draws the text: deck.gl computes only its colors again.
      expect(model).toBe(lastModel);
    });
  });
}
