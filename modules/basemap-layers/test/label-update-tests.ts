// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, LayerExtension, MapView} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';

const CENTER = 64;
const VIEW_STATE = {longitude: 0, latitude: 0, zoom: 2};

/** A style with a text at the center of the view. */
function createStyle(paint: Record<string, unknown> = {}) {
  return {
    version: 8,
    sources: {
      places: {
        type: 'geojson',
        data: {
          type: 'Feature',
          id: 1,
          properties: {},
          geometry: {type: 'Point', coordinates: [0, 0]}
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#fff'}},
      {
        id: 'names',
        type: 'symbol',
        source: 'places',
        layout: {'text-field': 'HHH', 'text-size': 40},
        paint
      }
    ]
  };
}

/** The text of a hidden feature is transparent. */
const STYLE = createStyle({
  'text-opacity': ['case', ['boolean', ['feature-state', 'hidden'], false], 0, 1]
});
/** The states of the source, which stay the same object in a new `featureState`. */
const STATES = {1: {hidden: false}};

/** An extension that changes nothing, with an async prop. */
class EmptyExtension extends LayerExtension {
  static extensionName = 'EmptyExtension';
  static defaultProps = {palette: {type: 'object', value: null, async: true}};
}

const EXTENSION = new EmptyExtension();

/** A basemap with new objects in its props, as an application often makes them in each render. */
function createBasemap(mode: string, props: Record<string, unknown> = {}) {
  return new BasemapLayer({
    id: 'basemap',
    mode,
    fontFamily: 'sans-serif',
    style: STYLE,
    featureState: {places: STATES, other: {}},
    insertLayers: [],
    poleColor: [0, 0, 255],
    getStyleLayerProps: () => ({extensions: [EXTENSION]}),
    ...props
  } as any);
}

/** Whether the center of the image has pixels of the text, which is dark on white. */
function hasText(image: ImageData): boolean {
  for (let y = CENTER - 20; y < CENTER + 20; y++) {
    for (let x = CENTER - 30; x < CENTER + 30; x++) {
      if (image.data[4 * (y * image.width + x)] < 100) {
        return true;
      }
    }
  }
  return false;
}

/** Registers the tests of the label layers of a new basemap with the same id, for one GPU backend. */
export function defineLabelUpdateTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each([
    ['map', MapView],
    ['globe', GlobeView]
  ])(`${options.deviceType}: a new basemap with the same id on a %s`, (mode, View: any) => {
    const first = {view: new View({id: mode}), viewState: VIEW_STATE};
    const next = {...first, update: true};

    test('updates no label layer if the values of its props are equal', async () => {
      const image = await render([createBasemap(mode)], first);
      expect(hasText(image)).toBe(true);
      const updateState = vi.spyOn(MVTLabelLayer.prototype, 'updateState');
      const updated = await render([createBasemap(mode)], next);
      expect(updateState).not.toHaveBeenCalled();
      expect(updated.data).toEqual(image.data);
    });

    test('gives a changed value to its labels', async () => {
      expect(hasText(await render([createBasemap(mode)], first))).toBe(true);
      // The style is the same object: only the prop of the label layers changes.
      const getStyleLayerProps = () => ({extensions: [EXTENSION], opacity: 0});
      expect(hasText(await render([createBasemap(mode, {getStyleLayerProps})], next))).toBe(false);
      expect(hasText(await render([createBasemap(mode)], next))).toBe(true);
      // deck.gl keeps an async prop of an extension in an object of its own.
      const updateState = vi.spyOn(MVTLabelLayer.prototype, 'updateState');
      for (const palette of [{enabled: false}, {enabled: true}]) {
        updateState.mockClear();
        const getPaletteProps = () => ({extensions: [EXTENSION], palette});
        await render([createBasemap(mode, {getStyleLayerProps: getPaletteProps})], next);
        expect(updateState).toHaveBeenCalled();
      }
      await render([createBasemap(mode)], next);
      const featureState = {places: {1: {hidden: true}}};
      expect(hasText(await render([createBasemap(mode, {featureState})], next))).toBe(false);
      expect(hasText(await render([createBasemap(mode)], next))).toBe(true);
      const style = createStyle({'text-color': '#f0f0f0'});
      expect(hasText(await render([createBasemap(mode, {style})], next))).toBe(false);
    });

    test('draws the last value of a paint transition of its labels', async () => {
      // No value reads a state, so the labels of the two styles differ only in their style layer.
      const opaque = createBasemap(mode, {style: createStyle({'text-opacity': 1})});
      expect(hasText(await render([opaque], first))).toBe(true);
      const style = {...createStyle({'text-opacity': 0}), transition: {duration: 200, delay: 0}};
      expect(hasText(await render([createBasemap(mode, {style})], next))).toBe(false);
    });
  });
}
