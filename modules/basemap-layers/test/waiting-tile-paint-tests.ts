// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {ZoomStepBudget} from '../src/zoom-step-budget';
import type {BackendPaintTestOptions} from './backend-paint-tests';

/**
 * The tests of the paint of tiles that wait after a zoom step, for one GPU backend. The browser suite
 * of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 512;
const TIMEOUT = 60_000;
/** The first zoom, the last zoom before a step of 0.25 zoom levels, and a zoom after it. */
const ZOOMS = [8.02, 8.24, 8.28];
/** The width of the lines is 4 pixels at zoom 8, and grows by 80 pixels in a zoom level. */
const getWidth = (zoom: number) => 4 + 80 * (zoom - 8);

/** A line from west to east through the middle of each tile. */
const fetchTile = async () => [
  {
    type: 'Feature',
    properties: {layerName: 'road', factor: 1},
    geometry: {type: 'LineString', coordinates: [[0, 0.5], [1, 0.5]]}
  }
];

function getStyle(factor: unknown): any {
  const width = [8, 9].flatMap(zoom => [zoom, ['*', getWidth(zoom), factor]]);
  return {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], tileSize: 256}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'road',
        type: 'line',
        source: 'tiles',
        'source-layer': 'road',
        paint: {'line-width': ['interpolate', ['linear'], ['zoom'], ...width]}
      }
    ]
  };
}

/** The widths of the lines that are completely in a frame, in pixels, the least first. */
function getWidths({data}: ImageData): number[] {
  const widths: number[] = [];
  for (let x = 16; x < SIZE; x += 32) {
    // A line at the top edge is not complete.
    let start = -1;
    for (let y = 1; y < SIZE; y++) {
      const [last, dark] = [y - 1, y].map(row => data[(row * SIZE + x) * 4] < 128);
      if (dark && !last) {
        start = y;
      } else if (last && !dark && start > 0) {
        widths.push(y - start);
      }
    }
  }
  return widths.sort((a, b) => a - b);
}

/** Registers the tests of the paint of tiles that wait after a zoom step for one GPU backend. */
export function defineWaitingTilePaintTests({deviceType, adapters}: BackendPaintTestOptions): void {
  let deck: any = null;
  let parent: HTMLDivElement | null = null;
  let frame: ImageData | null = null;
  const errors: Error[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
    frame = null;
    errors.length = 0;
  });

  const getViewState = (zoom: number) => ({longitude: 0.3, latitude: 0.3, zoom});

  /** Updates the layers and draws one frame, as deck.gl does in an animation frame. */
  function drawAt(zoom: number): number[] {
    deck.setProps({viewState: getViewState(zoom)});
    deck.layerManager.updateLayers();
    deck.redraw('test');
    expect(errors).toEqual([]);
    return getWidths(frame!);
  }

  const getVectorLayers = (): any[] =>
    (deck.layerManager?.getLayers() ?? []).filter((layer: any) => layer.state?.keptTileLayers);

  describe(`${deviceType}: the paint of tiles that wait after a zoom step`, () => {
    test.each([
      {name: 'a width of the style layer', factor: 1, tolerance: 1},
      // The attributes of a tile that waits have the widths at both ends of the last step.
      {name: 'a width of each feature', factor: ['get', 'factor'], tolerance: 3}
    ])(
      '$name does not go back to an earlier zoom',
      async ({factor, tolerance}) => {
        parent = document.createElement('div');
        document.body.append(parent);
        deck = new Deck({
          parent,
          width: SIZE,
          height: SIZE,
          useDevicePixels: false,
          deviceProps: {type: deviceType, adapters},
          views: new MapView(),
          viewState: getViewState(ZOOMS[0]),
          layers: [
            new BasemapLayer({id: 'basemap', style: getStyle(factor), fetch: fetchTile} as any)
          ],
          onError: (error: Error) => {
            errors.push(error);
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
            const layers = getVectorLayers();
            expect(layers.length > 0 && layers.every(layer => layer.isLoaded)).toBe(true);
            const widths = drawAt(ZOOMS[0]);
            expect(widths[0]).toBeGreaterThan(getWidth(ZOOMS[0]) - 1);
            expect(widths.at(-1)).toBeLessThan(getWidth(ZOOMS[0]) + 1);
          },
          {timeout: TIMEOUT / 2, interval: 50}
        );
        const before = drawAt(ZOOMS[1]);
        expect(Math.abs(before[0] - getWidth(ZOOMS[1]))).toBeLessThanOrEqual(1);

        // Two tiles get new sublayers in this frame, and the others wait.
        let count = 2;
        vi.spyOn(ZoomStepBudget.prototype, 'take').mockImplementation(() => count-- > 0);
        const after = drawAt(ZOOMS[2]);
        const waiting = getVectorLayers().map(layer => layer.state.waitingTiles.size);
        expect(Math.max(...waiting)).toBeGreaterThan(0);
        // Each line is there.
        expect(before.length).toBeGreaterThanOrEqual(SIZE / 32);
        expect(after.length).toBe(before.length);
        expect(after[0]).toBeGreaterThanOrEqual(before[0]);
        expect(after[0]).toBeGreaterThanOrEqual(getWidth(ZOOMS[2]) - tolerance);
        expect(after.at(-1)).toBeLessThanOrEqual(getWidth(ZOOMS[2]) + 1);
      },
      TIMEOUT
    );
  });
}
