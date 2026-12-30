// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, type Viewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from '../src/projected-viewport';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of sprite images on a globe, for one GPU backend. The browser suite of this module runs
 * them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * As in MapLibre GL JS, the images repeat on the Web Mercator map: a pixel shows the part of the image
 * that is at the longitude and latitude of the pixel.
 */

const IMAGE_SIZE = 16;
/** The colors of the quarters of the image: north-west, north-east, south-west and south-east. */
const QUARTERS = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255],
  [255, 255, 0]
];

type GlobePatternView = {
  title: string;
  viewState: Record<string, number>;
  /** The props of the `GlobeView`. */
  props?: Record<string, unknown>;
};

/** The views in which the images of fills are correct too. */
const VIEWS: GlobePatternView[] = [
  {title: 'at a low zoom', viewState: {longitude: 10, latitude: 30, zoom: 1.2}},
  // Above zoom 12, deck.gl draws a map.
  {title: 'in the map above zoom 12', viewState: {longitude: 10, latitude: 48, zoom: 12.6}}
];

/**
 * Views in which only the images of the background are correct at each pixel. The image of a fill is
 * placed at the vertices of its polygons, and the GPU interpolates it on their flat triangles.
 */
const BACKGROUND_VIEWS: GlobePatternView[] = [
  {
    title: 'in a tilted view',
    viewState: {longitude: 10, latitude: -35, zoom: 5.6, pitch: 50, bearing: 30}
  },
  {title: 'at longitude 180', viewState: {longitude: 179.99, latitude: 10, zoom: 7.3}},
  {title: 'at a high zoom', viewState: {longitude: 10, latitude: 48, zoom: 11.9}},
  {title: 'near a pole', viewState: {longitude: 10, latitude: 84, zoom: 4.6}},
  {
    title: 'with an orthographic camera',
    viewState: {longitude: 10, latitude: 48, zoom: 3.3},
    props: {orthographic: true}
  }
];

/** The index files of a sprite with the image `quarters`. */
async function createSpriteFiles(): Promise<Record<string, BodyInit>> {
  const canvas = new OffscreenCanvas(IMAGE_SIZE, IMAGE_SIZE);
  const context = canvas.getContext('2d')!;
  QUARTERS.forEach(([red, green, blue], index) => {
    context.fillStyle = `rgb(${red}, ${green}, ${blue})`;
    const half = IMAGE_SIZE / 2;
    context.fillRect((index % 2) * half, Math.floor(index / 2) * half, half, half);
  });
  const image = {x: 0, y: 0, width: IMAGE_SIZE, height: IMAGE_SIZE, pixelRatio: 1};
  return {
    'sprite.json': JSON.stringify({quarters: image}),
    'sprite.png': await canvas.convertToBlob({type: 'image/png'})
  };
}

/** The quarter of the image at a place of the screen, or `null` past the edge of the globe. */
function getQuarter(viewport: Viewport, x: number, y: number): number | null {
  const position = viewport.unproject([x, y]);
  const [column, row] = viewport.project([...position, 0]);
  if (Math.hypot(column - x, row - y) > 0.01) {
    return null;
  }
  const [east, north] = lngLatToMercatorWorld(position);
  const [right, down] = [east, MERCATOR_WORLD_SIZE - north].map(distance => {
    const repeats = (distance * 2 ** Math.floor(viewport.zoom)) / IMAGE_SIZE;
    return repeats - Math.floor(repeats) >= 0.5;
  });
  return (right ? 1 : 0) + (down ? 2 : 0);
}

/** The quarter of the image at a pixel and at the 8 pixels around it, or `null` if they differ. */
function getCommonQuarter(viewport: Viewport, x: number, y: number): number | null {
  const quarters = [-1, 0, 1].flatMap(dy =>
    [-1, 0, 1].map(dx => getQuarter(viewport, x + 0.5 + dx, y + 0.5 + dy))
  );
  return quarters.every(quarter => quarter === quarters[0]) ? quarters[0] : null;
}

/** Registers the tests of sprite images on a globe for one GPU backend. */
export function defineGlobePatternTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe.each([
    {type: 'background', views: [...VIEWS, ...BACKGROUND_VIEWS]},
    {type: 'fill', views: VIEWS}
  ])(`${deviceType}: the image of a $type on a globe`, ({type, views}) => {
    test.each(views)('$title', async ({viewState, props}) => {
      const view = new GlobeView({id: 'view', resolution: 10, ...props} as any);
      const files = await createSpriteFiles();
      const ring = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
      const image = await render(
        [
          new BasemapLayer({
            id: 'basemap',
            mode: 'globe',
            style: {
              version: 8,
              sprite: 'https://sprites.test/sprite',
              sources: {world: {type: 'geojson', data: {type: 'Polygon', coordinates: [ring]}}},
              layers: [
                {
                  id: 'pattern',
                  type,
                  ...(type === 'fill' && {source: 'world'}),
                  paint: {[`${type}-pattern`]: 'quarters'}
                }
              ]
            },
            loadOptions: {
              fetch: async (url: string) => {
                const name = Object.keys(files).find(ending => url.endsWith(ending));
                return new Response(name ? files[name] : null, {status: name ? 200 : 404});
              }
            }
          } as any)
        ],
        {view, viewState}
      );
      const viewport = view.makeViewport({
        width: SIZE,
        height: SIZE,
        viewState: viewState as any
      })!;
      let checked = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const quarter = getCommonQuarter(viewport, x, y);
          if (quarter !== null) {
            checked++;
            expectColor(pixel(image, x, y), QUARTERS[quarter], 40);
          }
        }
      }
      expect(checked).toBeGreaterThan(1500);
    });
  });
}
