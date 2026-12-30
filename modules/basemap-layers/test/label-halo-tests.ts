// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView, WebMercatorViewport} from '@deck.gl/core';
import {afterEach, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {BackendPaintTestOptions} from './backend-paint-tests';

/**
 * The tests of labels with halos of their own, for one GPU backend. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const SIZE = 400;
const VIEW = {longitude: 0, latitude: 0, zoom: 4};
const COLUMNS = 4;
const ROWS = 5;
const CELL = [SIZE / COLUMNS, SIZE / ROWS];

/** The halo of the label in each cell of a grid: every label has another one, or none. */
const HALOS = Array.from({length: COLUMNS * ROWS}, (_, index) => ({
  color: [255, 40 + 10 * index, 0],
  width: index % 5
}));

function getStyle(): any {
  const viewport = new WebMercatorViewport({...VIEW, width: SIZE, height: SIZE});
  return {
    version: 8,
    sources: {
      labels: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: HALOS.map(({color, width}, index) => ({
            type: 'Feature',
            properties: {color: `rgb(${color.join()})`, width},
            geometry: {
              type: 'Point',
              coordinates: viewport.unproject([
                ((index % COLUMNS) + 0.5) * CELL[0],
                (Math.floor(index / COLUMNS) + 0.5) * CELL[1]
              ])
            }
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'labels',
        type: 'symbol',
        source: 'labels',
        layout: {'text-field': 'HH', 'text-size': 32, 'text-allow-overlap': true},
        paint: {
          'text-color': '#0000ff',
          'text-halo-color': ['get', 'color'],
          'text-halo-width': ['get', 'width']
        }
      }
    ]
  };
}

type CellMeasure = {
  /** The width of all pixels that are not black. */
  width: number;
  /** The mean color of the pixels that show the halo alone, or null. */
  haloColor: number[] | null;
};

/** Measures the label in each cell of the grid. */
function measureCells({data, width}: ImageData): CellMeasure[] {
  return HALOS.map((_, index) => {
    const left = (index % COLUMNS) * CELL[0];
    const top = Math.floor(index / COLUMNS) * CELL[1];
    let [min, max] = [Infinity, -Infinity];
    const sum = [0, 0, 0];
    let count = 0;
    for (let y = top; y < top + CELL[1]; y++) {
      for (let x = left; x < left + CELL[0]; x++) {
        const i = (y * width + x) * 4;
        const [red, green, blue] = data.slice(i, i + 3);
        if (Math.max(red, blue) > 127) {
          min = Math.min(min, x);
          max = Math.max(max, x + 1);
        }
        if (red > 250 && blue < 5) {
          sum[0] += red;
          sum[1] += green;
          sum[2] += blue;
          count++;
        }
      }
    }
    return {width: max - min, haloColor: count ? sum.map(value => value / count) : null};
  });
}

/** Registers the label halo tests for one GPU backend. */
export function defineLabelHaloTests({
  deviceType,
  adapters,
  saveFrame
}: BackendPaintTestOptions): void {
  let deck: Deck<any> | null = null;
  let parent: HTMLDivElement | null = null;

  afterEach(() => {
    deck?.finalize();
    deck = null;
    parent?.remove();
    parent = null;
  });

  test(`${deviceType}: draws each label with its own halo`, async () => {
    parent = document.createElement('div');
    document.body.append(parent);
    let frame: ImageData | null = null;
    const errors: Error[] = [];
    deck = new Deck({
      parent,
      width: SIZE,
      height: SIZE,
      useDevicePixels: false,
      deviceProps: {type: deviceType, adapters},
      onDeviceInitialized: device => expect(device.type).toBe(deviceType),
      views: new MapView(),
      initialViewState: VIEW,
      layers: [
        new BasemapLayer({
          id: 'basemap',
          mode: 'map',
          style: getStyle(),
          fontFamily: 'sans-serif',
          labelPlacementInterval: 0
        })
      ],
      onError: error => {
        errors.push(error);
      },
      onAfterRender: () => {
        const canvas = document.createElement('canvas');
        canvas.width = SIZE;
        canvas.height = SIZE;
        const context = canvas.getContext('2d')!;
        context.drawImage(deck!.getCanvas()!, 0, 0);
        frame = context.getImageData(0, 0, SIZE, SIZE);
      }
    });
    let last = '';
    let cells: CellMeasure[] = [];
    for (let i = 0; i < 200; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(errors).toEqual([]);
      if ((deck as any).layerManager) {
        deck.redraw('read');
      }
      cells = frame ? measureCells(frame) : [];
      const current = JSON.stringify(cells);
      if (cells.length && cells.every(({width}) => Number.isFinite(width)) && current === last) {
        break;
      }
      last = current;
    }
    await saveFrame?.('label-halos', (deck.getCanvas() as HTMLCanvasElement).toDataURL());

    const textWidth = cells[0].width;
    expect(textWidth).toBeGreaterThan(30);
    cells.forEach(({width, haloColor}, index) => {
      const halo = HALOS[index];
      const message = JSON.stringify({index, width, haloColor, halo, textWidth});
      expect(Math.abs(width - textWidth - 2 * halo.width), message).toBeLessThanOrEqual(1);
      if (halo.width > 1) {
        haloColor!.forEach((value, channel) => {
          expect(Math.abs(value - halo.color[channel]), message).toBeLessThan(3);
        });
      } else if (!halo.width) {
        expect(haloColor, message).toBeNull();
      }
    });
    // One pair of sublayers draws all labels: the glyphs, and the boxes that pick the labels.
    const layers = (deck as any).layerManager.getLayers();
    expect(layers.filter(({id}: {id: string}) => /-text$|-text-\d+$/.test(id))).toHaveLength(1);
  });
}
