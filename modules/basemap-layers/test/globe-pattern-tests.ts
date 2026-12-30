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
  /** `fill-translate`, in pixels to the east and to the south. */
  translate?: [number, number];
};

const VIEWS: GlobePatternView[] = [
  {title: 'at a low zoom', viewState: {longitude: 10, latitude: 30, zoom: 1.2}},
  // Above zoom 12, deck.gl draws a map.
  {title: 'in the map above zoom 12', viewState: {longitude: 10, latitude: 48, zoom: 12.6}},
  {
    title: 'in a tilted view',
    viewState: {longitude: 10, latitude: -35, zoom: 5.6, pitch: 50, bearing: 30}
  },
  {title: 'at longitude 180', viewState: {longitude: 179.99, latitude: 10, zoom: 7.3}},
  {title: 'at a high zoom', viewState: {longitude: 10, latitude: 48, zoom: 11.9}},
  {title: 'at a high latitude', viewState: {longitude: 10, latitude: 66, zoom: 5.6}},
  {title: 'near a pole', viewState: {longitude: 10, latitude: 80, zoom: 5.6}},
  {
    title: 'with an orthographic camera',
    viewState: {longitude: 10, latitude: 48, zoom: 3.3},
    props: {orthographic: true}
  }
];

/** Views in which the image moves with the fill. The fill covers the whole view. */
const TRANSLATED_VIEWS: GlobePatternView[] = [
  {
    title: 'with a translation',
    viewState: {longitude: 10, latitude: 66, zoom: 5.6, bearing: 30},
    translate: [21, -13]
  },
  {
    title: 'with a translation in the map above zoom 12',
    viewState: {longitude: 10, latitude: 48, zoom: 12.6},
    translate: [21, -13]
  }
];

/** The index files of a sprite with the image `quarters`. */
async function createSpriteFiles(size: number): Promise<Record<string, BodyInit>> {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  QUARTERS.forEach(([red, green, blue], index) => {
    context.fillStyle = `rgb(${red}, ${green}, ${blue})`;
    const half = size / 2;
    context.fillRect((index % 2) * half, Math.floor(index / 2) * half, half, half);
  });
  const image = {x: 0, y: 0, width: size, height: size, pixelRatio: 1};
  return {
    'sprite.json': JSON.stringify({quarters: image}),
    'sprite.png': await canvas.convertToBlob({type: 'image/png'})
  };
}

/** Creates a layer that draws the image `quarters` in a ring, or on the background of a globe. */
async function createPatternLayer({
  type,
  paint,
  ring = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]],
  imageSize = IMAGE_SIZE
}: {
  type: string;
  paint?: Record<string, unknown>;
  ring?: number[][];
  imageSize?: number;
}): Promise<BasemapLayer> {
  const files = await createSpriteFiles(imageSize);
  return new BasemapLayer({
    id: 'basemap',
    mode: 'globe',
    style: {
      version: 8,
      sprite: 'https://sprites.test/sprite',
      sources: {polygon: {type: 'geojson', data: {type: 'Polygon', coordinates: [ring]}}},
      layers: [
        {
          id: 'pattern',
          type,
          ...(type === 'fill' && {source: 'polygon'}),
          paint: {[`${type}-pattern`]: 'quarters', ...paint}
        }
      ]
    },
    loadOptions: {
      fetch: async (url: string) => {
        const name = Object.keys(files).find(ending => url.endsWith(ending));
        return new Response(name ? files[name] : null, {status: name ? 200 : 404});
      }
    }
  } as any);
}

/** How `getQuarter` finds the image. `worldCopy` counts the copies of the world to the east. */
type ImagePlace = {translate?: [number, number]; imageSize?: number; worldCopy?: number};

/** The quarter of the image at a place of the screen, or `null` past the edge of the globe. */
function getQuarter(
  viewport: Viewport,
  [x, y]: [number, number],
  {translate = [0, 0], imageSize = IMAGE_SIZE, worldCopy = 0}: ImagePlace
): number | null {
  const position = viewport.unproject([x, y]);
  const [column, row] = viewport.project([...position, 0]);
  if (Math.hypot(column - x, row - y) > 0.01) {
    return null;
  }
  // The images continue past longitude 180, from the center of the view.
  const {longitude} = viewport as Viewport & {longitude: number};
  position[0] += 360 * (Math.round((longitude - position[0]) / 360) + worldCopy);
  const [east, north] = lngLatToMercatorWorld(position);
  const [right, down] = [east, MERCATOR_WORLD_SIZE - north].map((distance, axis) => {
    const start = distance - translate[axis] / 2 ** viewport.zoom;
    const repeats = (start * 2 ** Math.floor(viewport.zoom)) / imageSize;
    return repeats - Math.floor(repeats) >= 0.5;
  });
  return (right ? 1 : 0) + (down ? 2 : 0);
}

/** The quarter of the image at a pixel and at the 8 pixels around it, or `null` if they differ. */
function getCommonQuarter(
  viewport: Viewport,
  [x, y]: [number, number],
  place: ImagePlace
): number | null {
  const quarters = [-1, 0, 1].flatMap(dy =>
    [-1, 0, 1].map(dx => getQuarter(viewport, [x + 0.5 + dx, y + 0.5 + dy], place))
  );
  return quarters.every(quarter => quarter === quarters[0]) ? quarters[0] : null;
}

/** Registers the tests of sprite images on a globe for one GPU backend. */
export function defineGlobePatternTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  describe.each([
    {type: 'background', views: VIEWS},
    {type: 'fill', views: [...VIEWS, ...TRANSLATED_VIEWS]}
  ])(`${deviceType}: the image of a $type on a globe`, ({type, views}) => {
    test.each(views)('$title', async ({viewState, props, translate}) => {
      const view = new GlobeView({id: 'view', resolution: 10, ...props} as any);
      const paint = translate && {'fill-translate': translate};
      const image = await render([await createPatternLayer({type, paint})], {view, viewState});
      const viewport = view.makeViewport({
        width: SIZE,
        height: SIZE,
        viewState: viewState as any
      })!;
      let checked = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const quarter = getCommonQuarter(viewport, [x, y], {translate});
          if (quarter !== null) {
            checked++;
            expectColor(pixel(image, x, y), QUARTERS[quarter], 40);
          }
        }
      }
      expect(checked).toBeGreaterThan(1500);
    });
  });

  test(`${deviceType}: the outline of a fill on a globe has the image of the fill past longitude 180`, async () => {
    // The world does not have a whole number of images of this size.
    const imageSize = 24;
    const view = new GlobeView({id: 'view', resolution: 10} as any);
    const viewState = {longitude: 179.9, latitude: 0, zoom: 5};
    const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState: viewState as any})!;
    const rows = Array.from({length: SIZE}, (_, y) => y);
    const getQuarters = (x: number, worldCopy = 0) =>
      rows.map(y => getCommonQuarter(viewport, [x, y], {imageSize, worldCopy}));
    // A column more than 0.2 degrees past longitude 180. There, the images have another color without
    // the way around the world: a vertex has the longitude -179.8 degrees, not 180.2.
    const column = Array.from({length: 30}, (_, x) => SIZE / 2 + 15 + x).find(x => {
      const otherQuarters = getQuarters(x, -1);
      return getQuarters(x).some(
        (quarter, y) => quarter !== null && otherQuarters[y] !== null && quarter !== otherQuarters[y]
      );
    })!;
    // The edge of the polygon goes through the centers of its pixels.
    const [longitude] = viewport.unproject([column + 0.5, SIZE / 2]);
    const east = longitude > 0 ? longitude - 360 : longitude;
    const ring = [[-180, -10], [east, -10], [east, 10], [-180, 10], [-180, -10]];
    const layer = await createPatternLayer({type: 'fill', ring, imageSize});
    const image = await render([layer], {view, viewState});
    const wrong = getQuarters(column).flatMap((quarter, y) => {
      if (quarter === null) {
        return [];
      }
      // The outline covers a part of the pixel.
      const color = pixel(image, column, y).slice(0, 3);
      const brightest = Math.max(...color);
      const isRight = QUARTERS[quarter].every(
        (value, channel) => Math.abs((color[channel] / brightest) * 255 - value) < 60
      );
      return brightest > 40 && isRight ? [] : [`${y}: ${color} is not ${QUARTERS[quarter]}`];
    });
    expect(wrong).toEqual([]);
  });
}
