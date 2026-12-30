// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';

/**
 * The tests of the background of a map, for one GPU backend. The browser suite of this module runs them
 * on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 512;

const STYLE: any = {
  version: 8,
  sources: {},
  layers: [{id: 'background', type: 'background', paint: {'background-color': '#ff0000'}}]
};

type TestView = {
  longitude: number;
  latitude: number;
  zoom: number;
  pitch?: number;
  bearing?: number;
  position?: [number, number, number];
};

const CASES: {name: string; views: TestView[]; repeat?: boolean; gap?: number}[] = [
  // Before, some GPUs lost the top 19 rows of this view.
  {name: 'a pitched view', views: [{longitude: 0, latitude: 45, zoom: 17.3, pitch: 55, bearing: 20}]},
  // deck.gl has another projection from zoom 12 on.
  {name: 'zoom 11.99', views: [{longitude: 7, latitude: 45, zoom: 11.99, pitch: 60}]},
  {name: 'zoom 12', views: [{longitude: 7, latitude: 45, zoom: 12, pitch: 60}]},
  {name: 'a high zoom', views: [{longitude: -122.4, latitude: 37.8, zoom: 22, pitch: 60, bearing: -130}]},
  {
    name: 'a view with its center high above the ground',
    views: [{longitude: 0, latitude: 0, zoom: 22, pitch: 60, position: [0, 0, 1000]}]
  },
  {name: 'a view far in the north', views: [{longitude: 30, latitude: 84, zoom: 16, pitch: 60}]},
  {
    name: 'a view of two copies of the world',
    views: [{longitude: 179.9999, latitude: -17, zoom: 16, pitch: 60, bearing: 70}],
    repeat: true,
    // The corners of the copies have the rounding error of a 32-bit float.
    gap: 4 * SIZE
  },
  {
    name: 'two views of different places',
    views: [
      {longitude: 0, latitude: 45, zoom: 17.3, pitch: 55},
      {longitude: -70, latitude: -33, zoom: 14, pitch: 0}
    ]
  },
  {
    name: 'a view and its overview at a low zoom',
    views: [
      {longitude: 10, latitude: 45, zoom: 18, pitch: 60},
      {longitude: 10, latitude: 45, zoom: 3}
    ]
  }
];

/** Registers the tests of the background of a map for one GPU backend. */
export function defineMapBackgroundTests({deviceType, adapters}: BackendPaintTestOptions): void {
  let deck: any = null;
  let parent: HTMLDivElement | null = null;

  afterEach(() => {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
  });

  describe(`${deviceType}: the background of a map`, () => {
    test.each(CASES)('fills $name', async ({views, repeat = false, gap = 0}) => {
      let frame: ImageData | null = null;
      const errors: string[] = [];
      parent = document.createElement('div');
      document.body.append(parent);
      const share = 100 / views.length;
      deck = new Deck({
        parent,
        width: SIZE,
        height: SIZE,
        useDevicePixels: false,
        deviceProps: {type: deviceType, adapters},
        onDeviceInitialized: (device: any) => expect(device.type).toBe(deviceType),
        views: views.map(
          (_, index) => new MapView({id: `view-${index}`, x: `${index * share}%`, width: `${share}%`, repeat})
        ),
        viewState: Object.fromEntries(views.map((view, index) => [`view-${index}`, view])),
        layers: [new BasemapLayer({id: 'basemap', style: STYLE} as any)],
        onError: (error: Error) => {
          errors.push(error.message);
        },
        onAfterRender: () => {
          const canvas = new OffscreenCanvas(SIZE, SIZE);
          const context = canvas.getContext('2d')!;
          context.drawImage(deck.getCanvas(), 0, 0);
          frame = context.getImageData(0, 0, SIZE, SIZE);
        }
      } as any);
      await vi.waitFor(
        () => {
          deck.redraw('test');
          const middle = ((SIZE / 2) * SIZE + 9) * 4;
          expect([...(frame?.data.slice(middle, middle + 4) ?? [])]).toEqual([255, 0, 0, 255]);
        },
        {timeout: 20_000, interval: 50}
      );
      const empty: string[] = [];
      frame!.data.forEach((value, index, data) => {
        if (index % 4 === 0 && (value < 255 || data[index + 3] < 255)) {
          empty.push(`${(index / 4) % SIZE},${Math.floor(index / 4 / SIZE)}`);
        }
      });
      expect(empty.length, `empty pixels: ${empty.slice(0, 5).join(' ')}`).toBeLessThanOrEqual(gap);
      expect(errors).toEqual([]);
    }, 30_000);
  });
}
