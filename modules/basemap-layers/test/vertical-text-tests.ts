// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';
import {getColorBox} from './covered-box';

/**
 * The tests of labels that are written from top to bottom, for one GPU backend: at a point on a map
 * and on a globe, and along a steep line. The rendering suite runs them on WebGL and WebGPU. The
 * comparisons with MapLibre GL JS test the layout itself.
 */

/** The middle of a tile, so that the tile has all of the line. */
const VIEW = {longitude: 22.5, latitude: 21.94, zoom: 3};
/** The ink of this character is wide and flat, so it shows whether the character is upright. */
const CHARACTER = '一';
const COUNT = 4;
const TEXT_SIZE = 24;
const FONT = 'sans-serif';

function getStyle(isAlongLine: boolean): any {
  const {longitude, latitude} = VIEW;
  const coordinates = [-10, 10].map(offset => [longitude, latitude + offset]);
  return {
    version: 8,
    sources: {
      label: {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry: isAlongLine
            ? {type: 'LineString', coordinates}
            : {type: 'Point', coordinates: [longitude, latitude]}
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'label',
        type: 'symbol',
        source: 'label',
        layout: {
          'text-field': CHARACTER.repeat(COUNT),
          'text-size': TEXT_SIZE,
          'text-allow-overlap': true,
          ...(isAlongLine
            ? {'symbol-placement': 'line-center'}
            : {'text-writing-mode': ['vertical']})
        },
        paint: {'text-color': '#ff0000'}
      }
    ]
  };
}

/** The width and the height of the ink of the character, in the font of the computer. */
function measureInk(): [number, number] {
  const context = document.createElement('canvas').getContext('2d')!;
  context.font = `${TEXT_SIZE}px ${FONT}`;
  const ink = context.measureText(CHARACTER);
  return [
    ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight,
    ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent
  ];
}

/** How many areas of ink there are one below the other, with rows without ink between them. */
function countInkAreas({data, width, height}: {data: ArrayLike<number>; width: number; height: number}) {
  let count = 0;
  let wasInk = false;
  for (let y = 0; y < height; y++) {
    let isInk = false;
    for (let x = 0; x < width && !isInk; x++) {
      const pixel = (y * width + x) * 4;
      isInk = data[pixel] > 64 && data[pixel + 1] < 64;
    }
    count += Number(isInk && !wasInk);
    wasInk = isInk;
  }
  return count;
}

/** Registers the tests of vertical text for one GPU backend. */
export function defineVerticalTextTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType} vertical text`, () => {
    test.each<[string, 'map' | 'globe', boolean]>([
      ['at a point on a map', 'map', false],
      ['at a point on a globe', 'globe', false],
      ['along a steep line', 'map', true]
    ])('has upright characters one below the other %s', async (_, mode, isAlongLine) => {
      const image = await render(
        [
          new BasemapLayer({
            id: 'basemap',
            mode,
            style: getStyle(isAlongLine),
            fontFamily: FONT,
            labelPlacementInterval: 0
          })
        ],
        {
          view: mode === 'globe' ? new GlobeView({id: 'globe', resolution: 5}) : new MapView({id: 'map'}),
          viewState: VIEW
        }
      );
      const [left, top, right, bottom] = getColorBox(image, 0);
      const [width, height] = measureInk();
      const message = JSON.stringify({box: [left, top, right, bottom], ink: [width, height]});
      expect(Math.abs(right - left - width), message).toBeLessThan(3);
      expect(Math.abs(bottom - top - (COUNT - 1) * TEXT_SIZE - height), message).toBeLessThan(3);
      expect(Math.abs((left + right - image.width) / 2), message).toBeLessThan(3);
      expect(countInkAreas(image)).toBe(COUNT);
    });
  });
}
