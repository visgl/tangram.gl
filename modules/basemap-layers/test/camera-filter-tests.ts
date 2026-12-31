// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {type Deck, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';

/** The names of the labels, and their colors. */
const COLORS = {red: [255, 0, 0], green: [0, 255, 0], blue: [0, 0, 255]};
type Name = keyof typeof COLORS;

type Camera = {longitude: number; latitude: number; zoom: number; pitch: number; bearing: number};

const createLayer = (id: string, filter: unknown) => ({
  id,
  type: 'symbol',
  source: 'places',
  ...(filter ? {filter} : {}),
  layout: {'text-field': 'HHH', 'text-size': 20},
  paint: {
    'text-color': [
      'match',
      ['get', 'name'],
      ...Object.entries(COLORS).flatMap(([name, color]) => [name, `rgb(${color})`]),
      '#000000'
    ]
  }
});

/** A style with one label layer for each filter, and a point for each name. */
function createStyle(points: Partial<Record<Name, number[]>>, filters: unknown[], state?: unknown): any {
  return {
    version: 8,
    ...(state ? {state} : {}),
    sources: {
      places: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: Object.entries(points).map(([name, coordinates]) => ({
            type: 'Feature',
            properties: {name},
            geometry: {type: 'Point', coordinates}
          }))
        }
      }
    },
    layers: filters.map((filter, index) => createLayer(`labels-${index}`, filter))
  };
}

/** The names of the labels that show in columns `start` to `end` of an image. */
function getNames({data, width}: ImageData, start = 0, end = width): Name[] {
  return (Object.keys(COLORS) as Name[]).filter(name => {
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      const column = (i / 4) % width;
      if (column >= start && column < end) {
        count += COLORS[name].every((value, k) => Math.abs(data[i + k] - value) < 60) ? 1 : 0;
      }
    }
    return count > 10;
  });
}

/** Registers the tests of filters that read the camera for one GPU backend. */
export function defineCameraFilterTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe.each([
    {
      mode: 'map' as const,
      view: new MapView({id: 'camera-filter-map'}),
      camera: {longitude: 11, latitude: 40, zoom: 8},
      // North and south of the center.
      reach: 0.09
    },
    {
      mode: 'globe' as const,
      view: new GlobeView({id: 'camera-filter-globe'}),
      camera: {longitude: 11, latitude: 5, zoom: 2},
      reach: 6
    }
  ])(`${deviceType}: filters that read the camera on a $mode`, ({mode, view, camera, reach}) => {
    const {longitude, latitude} = camera;
    const center = [longitude, latitude];

    /** The labels that show after the view moves through `cameras`. */
    const getDrawn = async (style: any, cameras: Partial<Camera>[], globalState?: object) => {
      const viewStates = cameras.map(item => ({...camera, pitch: 0, bearing: 0, ...item}));
      const layer = new BasemapLayer({id: 'basemap', mode, style, globalState} as any);
      const image = await render([layer], {
        view,
        previousViewStates: viewStates.slice(0, -1),
        viewState: viewStates[viewStates.length - 1]
      });
      return getNames(image);
    };

    test('the pitch hides a label, and the label below it shows', async () => {
      const isRed = ['==', ['get', 'name'], 'red'];
      const style = createStyle({red: center, blue: center}, [
        ['==', ['get', 'name'], 'blue'],
        ['all', isRed, ['<', ['pitch'], 30]]
      ]);
      expect(await getDrawn(style, [{pitch: 0}])).toEqual(['red']);
      expect(await getDrawn(style, [{pitch: 0}, {pitch: 45}])).toEqual(['blue']);
      expect(await getDrawn(style, [{pitch: 45}, {pitch: 0}])).toEqual(['red']);
    });

    test('a label that can overlap is also hidden', async () => {
      const style = createStyle({red: center}, [['<', ['pitch'], 30]]);
      style.layers[0].layout['text-allow-overlap'] = true;
      expect(await getDrawn(style, [{pitch: 0}])).toEqual(['red']);
      expect(await getDrawn(style, [{pitch: 0}, {pitch: 45}])).toEqual([]);
    });

    test('the bearing is from -180 to 180', async () => {
      const style = createStyle({red: center}, [['<', ['bearing'], 0]]);
      expect(await getDrawn(style, [{bearing: 90}])).toEqual([]);
      expect(await getDrawn(style, [{bearing: 90}, {bearing: 270}])).toEqual(['red']);
    });

    test('the distance selects near and far labels', async () => {
      const points = {red: [longitude, latitude + reach], blue: [longitude, latitude - reach]};
      const style = (filter: unknown) => createStyle(points, [filter]);
      const far = style(['>', ['distance-from-camera'], 1.02]);
      const near = style(['<', ['distance-from-camera'], 0.98]);
      expect(await getDrawn(near, [{pitch: 50}])).toEqual(['blue']);
      expect(await getDrawn(far, [{pitch: 50}])).toEqual(['red']);
      // The view turns to the south.
      expect(await getDrawn(far, [{pitch: 50}, {pitch: 50, bearing: 180}])).toEqual(['blue']);
    });

    test('a new style changes the limit', async () => {
      const draw = async (limit: number, update: boolean) => {
        const style = createStyle({red: center}, [['<', ['pitch'], limit]]);
        const viewState = {...camera, pitch: 45, bearing: 0};
        return getNames(await render([new BasemapLayer({id: 'basemap', mode, style})], {view, viewState, update}));
      };
      expect(await draw(30, false)).toEqual([]);
      expect(await draw(60, true)).toEqual(['red']);
      expect(await draw(30, true)).toEqual([]);
    });

    test('reads the global state with the camera', async () => {
      const style = createStyle(
        {red: center},
        [['<', ['pitch'], ['global-state', 'limit']]],
        {limit: {default: 30}}
      );
      expect(await getDrawn(style, [{pitch: 45}])).toEqual([]);
      expect(await getDrawn(style, [{pitch: 45}], {limit: 60})).toEqual(['red']);
    });

    test('a move of the camera does not make the labels again', async () => {
      /** The work that moves of the camera cause, and whether the label shows after each one. */
      const move = async (filter: unknown) => {
        const style = createStyle({red: center}, [filter]);
        const layer = new BasemapLayer({id: 'basemap', mode, style, labelPlacementInterval: 0});
        const shown: boolean[] = [];
        const spies = (['updateState', 'renderLayers', 'getLabelData'] as const).map(name =>
          vi.spyOn(MVTLabelLayer.prototype, name)
        );
        let counts: number[] = [];
        try {
          await render([layer], {
            view,
            viewState: {...camera, pitch: 0, bearing: 0},
            inspect: async deck => {
              const getLabels = (): MVTLabelLayer =>
                (deck as any).layerManager
                  .getLayers()
                  .find((item: unknown) => item instanceof MVTLabelLayer);
              const rows = getLabels().state.labelData;
              spies.forEach(spy => spy.mockClear());
              for (const pitch of [10, 40, 20]) {
                deck.setProps({initialViewState: {...camera, pitch, bearing: 0}});
                await expect.poll(() => (deck.getViewports()[0] as any).pitch).toBe(pitch);
                // The view rests, so that the labels are placed.
                await new Promise(resolve => setTimeout(resolve, 200));
                deck.redraw('test');
                const visibility = getLabels().state.placement!.getVisibility(deck.getViewports()[0]);
                shown.push(visibility!.values.some(value => value > 0));
              }
              expect(getLabels().state.labelData).toBe(rows);
              counts = spies.map(spy => spy.mock.calls.length);
            }
          });
        } finally {
          spies.forEach(spy => spy.mockRestore());
        }
        return {shown, counts};
      };
      const plain = await move(null);
      const filtered = await move(['<', ['pitch'], 30]);
      expect(plain.shown).toEqual([true, true, true]);
      expect(filtered.shown).toEqual([true, false, true]);
      expect(filtered.counts).toEqual(plain.counts);
    });
  });

  test(`${deviceType}: each view of a layer applies the filter with its own camera`, async () => {
    const camera = {longitude: 11, latitude: 40, zoom: 6, bearing: 0};
    const style = createStyle({red: [11, 40]}, [['<', ['pitch'], 30]]);
    const image = await render([new BasemapLayer({id: 'basemap', mode: 'map', style})], {
      view: [
        new MapView({id: 'left', x: 0, width: '50%'}),
        new MapView({id: 'right', x: '50%', width: '50%'})
      ] as any,
      viewState: {left: {...camera, pitch: 0}, right: {...camera, pitch: 45}},
      inspect: (deck: Deck<any>) => expect(deck.getViewports()).toHaveLength(2)
    });
    const sides = [getNames(image, 0, image.width / 2), getNames(image, image.width / 2)];
    expect(sides).toEqual([['red'], []]);
  });
}
