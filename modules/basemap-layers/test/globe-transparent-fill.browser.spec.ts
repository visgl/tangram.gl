// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {FixtureDeck} from './fixture-deck';
import {createStableFrameWait} from './stable-frame';

const SIZE = 128;
const BOX = [[0, 38], [10, 38], [10, 44], [0, 44], [0, 38]];

/** Draws a fill over a green background and returns the color in its middle. */
async function drawFill(mode: 'map' | 'globe', paint: Record<string, unknown>): Promise<number[]> {
  const parent = document.createElement('div');
  document.body.append(parent);
  let deck: FixtureDeck<any> | null = null;
  const errors: Error[] = [];
  const wait = createStableFrameWait({getDeck: () => deck, width: SIZE, background: '#ffffff'});
  const frame = wait.waitForStableFrame({frames: 5, timeout: 20000});
  deck = new FixtureDeck({
    parent,
    width: SIZE,
    height: SIZE,
    useDevicePixels: false,
    deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
    views: mode === 'map' ? new MapView({id: 'view'}) : new GlobeView({id: 'view'}),
    viewState: {longitude: 5, latitude: 41, zoom: 4},
    layers: [
      new BasemapLayer({
        id: 'basemap',
        mode,
        // A tile that does not load must fail the test, not look like a transparent fill.
        onError: (error: Error) => errors.push(error),
        style: {
          version: 8,
          sources: {
            box: {
              type: 'geojson',
              data: {
                type: 'Feature',
                properties: {},
                geometry: {type: 'Polygon', coordinates: [BOX]}
              }
            }
          },
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#00ff00'}},
            {id: 'box', type: 'fill', source: 'box', paint}
          ]
        }
      } as any)
    ],
    ...wait.deckProps
  } as any);
  try {
    const {data} = await frame;
    expect(errors).toEqual([]);
    const index = (SIZE * (SIZE / 2) + SIZE / 2) * 4;
    return [...data.slice(index, index + 3)];
  } finally {
    wait.cancel();
    deck.finalize();
    parent.remove();
  }
}

describe.each(['map', 'globe'] as const)('fills in %s mode', mode => {
  test('a visible fill covers the background', async () => {
    expect(await drawFill(mode, {'fill-color': '#ff0000'})).toEqual([255, 0, 0]);
  });

  test.each([
    {'fill-color': 'transparent'},
    {'fill-color': '#ff0000', 'fill-opacity': 0},
    {'fill-color': ['case', ['has', 'missing'], '#ff0000', 'transparent']}
  ])('a fully transparent fill draws nothing: %o', async paint => {
    expect(await drawFill(mode, paint)).toEqual([0, 255, 0]);
  });
});
