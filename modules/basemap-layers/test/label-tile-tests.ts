// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_CustomProjectionView as CustomProjectionView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  type RenderView,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of labels in the buffers of tiles, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * The tiles of a `geojson` source have a buffer of 128 pixels. So a point near a corner of a tile is
 * in four tiles. Only the tile that the point lies in draws its label.
 */

/** Four tiles of each zoom level meet at longitude and latitude 0. */
const PLACE = [0.1, 0.1];
const ZOOM = 3;

const STYLE: any = {
  version: 8,
  sprite: 'https://sprites.test/sprite',
  sources: {
    point: {
      type: 'geojson',
      data: {type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: PLACE}}
    }
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {
      id: 'icon',
      type: 'symbol',
      source: 'point',
      layout: {'icon-image': 'square', 'icon-allow-overlap': true, 'icon-ignore-placement': true},
      paint: {'icon-opacity': 0.4}
    },
    {
      id: 'text',
      type: 'symbol',
      source: 'point',
      layout: {
        'text-field': 'HH',
        'text-size': 20,
        'text-variable-anchor': ['top', 'bottom'],
        'text-radial-offset': 1
      },
      paint: {'text-color': '#0000ff'}
    }
  ]
};

/** Loads a sprite with a red square. */
async function fetchSprite(url: string): Promise<Response> {
  if (url.endsWith('.json')) {
    return Response.json({square: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}});
  }
  const canvas = new OffscreenCanvas(16, 16);
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 16, 16);
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

/** The sum of the coverage of the blue text, in the pixels of some rows. */
function getTextCoverage(image: ImageData, top: number, bottom: number): number {
  let coverage = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < image.width; x++) {
      const [red, , blue] = pixel(image, x, y);
      coverage += Math.max(0, blue - red) / 255;
    }
  }
  return coverage;
}

/** Registers the tests of labels in the buffers of tiles for one GPU backend. */
export function defineLabelTileTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const [longitude, latitude] = PLACE;
  const views: [string, RenderView][] = [
    [
      'on a globe',
      {
        view: new GlobeView({id: 'globe', resolution: 10}),
        viewState: {longitude, latitude, zoom: ZOOM}
      }
    ],
    [
      'in a projected view',
      {
        // The central meridian of the UTM zone 32N is 9 degrees to the east.
        view: new CustomProjectionView({id: 'projected', crs: 'EPSG:32632'}),
        viewState: {center: [longitude, latitude, 0], zoom: ZOOM}
      }
    ]
  ];

  describe(`${deviceType}: labels in the buffers of tiles`, () => {
    test.each(views)('a point near the corner of a tile has one label %s', async (_title, view) => {
      const layer = new BasemapLayer({
        id: 'basemap',
        style: STYLE,
        labelPlacementInterval: 0,
        loadOptions: {fetch: fetchSprite}
      } as any);
      const image = await render([layer], view);
      const center = SIZE / 2;
      // The icon has its opacity: a second icon at the same place makes it darker.
      expectColor(pixel(image, center, center), [255, 153, 153]);
      // The text is below the point. A second text at the same place takes the next anchor, above it.
      expect(getTextCoverage(image, center, SIZE)).toBeGreaterThan(50);
      expect(getTextCoverage(image, 0, center)).toBeLessThan(1);
    });
  });
}
