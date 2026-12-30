// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * MapLibre GL JS does not draw a fill with a constant `fill-opacity` of 0, but `queryRenderedFeatures`
 * finds its features. So a fill with a data-driven color draws no layer on the screen, and a pick
 * finds it.
 */

import {Deck, MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {Model} from '@luma.gl/engine';
import {afterEach, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createStableFrameWait} from './stable-frame';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';
const deviceType = typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__;

const SIZE = 128;

/** The models that draw. */
const drawn = new Set<string>();
const drawModel = Model.prototype.draw;
Model.prototype.draw = function (...args) {
  drawn.add(this.id);
  return drawModel.apply(this, args);
};

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;
const wait = createStableFrameWait({getDeck: () => deck, width: SIZE, minLayers: 3, background: '#ffffff'});

afterEach(() => {
  wait.cancel();
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/** Draws a fill over a green background. Returns the color in its middle and the pick there. */
async function drawAndPick(mode: 'map' | 'globe', paint: Record<string, unknown>) {
  parent = document.createElement('div');
  document.body.append(parent);
  drawn.clear();
  const ring = [[-20, -20], [30, -20], [30, 30], [-20, 30], [-20, -20]];
  deck = new Deck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: deviceType, adapters: [deviceType === 'webgpu' ? webgpuAdapter : webgl2Adapter]},
    onDeviceInitialized: device => expect(device.type).toBe(deviceType),
    views: mode === 'globe' ? new GlobeView({id: 'globe'}) : new MapView({id: 'map', repeat: false}),
    viewState: {longitude: 5, latitude: 5, zoom: 2} as any,
    layers: [
      new BasemapLayer({
        id: 'basemap',
        mode,
        pickable: true,
        style: {
          version: 8,
          sources: {
            boxes: {
              type: 'geojson',
              data: {type: 'Feature', properties: {color: '#ff0000'}, geometry: {type: 'Polygon', coordinates: [ring]}}
            }
          },
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#00ff00'}},
            {id: 'box', type: 'fill', source: 'boxes', paint: {'fill-color': ['get', 'color'], ...paint}}
          ]
        } as any
      })
    ],
    ...wait.deckProps,
    onError: error => wait.fail(error)
  });
  const {data} = await wait.waitForStableFrame({frames: 4, timeout: 30_000});
  const middle = (SIZE * (SIZE / 2) + SIZE / 2) * 4;
  // Before the pick, which draws the fill in each case.
  const isDrawn = [...drawn].some(id => id.includes('box'));
  const info: any = await deck.pickObjectAsync({x: SIZE / 2, y: SIZE / 2});
  return {
    color: [...data.slice(middle, middle + 3)],
    isDrawn,
    picked: info?.basemapFeature?.styleLayerId
  };
}

test.each(['map', 'globe'] as const)('on a %s', async mode => {
  expect(await drawAndPick(mode, {'fill-opacity': 1})).toEqual({
    color: [255, 0, 0],
    isDrawn: true,
    picked: 'box'
  });
  wait.cancel();
  deck?.finalize();
  parent?.remove();
  expect(await drawAndPick(mode, {'fill-opacity': 0})).toEqual({
    color: [0, 255, 0],
    isDrawn: false,
    picked: 'box'
  });
}, 90_000);
