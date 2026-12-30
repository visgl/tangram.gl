// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares the images of `line-pattern` and `fill-extrusion-pattern` with those of MapLibre GL JS, at rest and
 * while they fade between two integer zooms.
 */

import {describe, expect, test} from 'vitest';
import {
  deviceType,
  drawMapLibre,
  drawTile,
  type FadeScene,
  getDeck,
  getDifference,
  toLngLat
} from './crossfade-comparison';

/** An image of four colors, a quarter for each. */
function createQuarters(width: number, height: number, colors: string[]): ImageData {
  const context = new OffscreenCanvas(width, height).getContext('2d')!;
  colors.forEach((color, index) => {
    context.fillStyle = color;
    context.fillRect(((index % 2) * width) / 2, Math.floor(index / 2) * (height / 2), width / 2, height / 2);
  });
  return context.getImageData(0, 0, width, height);
}

const IMAGES = {
  a: createQuarters(32, 16, ['#ff0000', '#0000ff', '#00aa00', '#000000']),
  b: createQuarters(16, 16, ['#ff8800', '#880088', '#008888', '#444400']),
  c: createQuarters(64, 16, ['#00ffff', '#ff00ff', '#ffff00', '#888888'])
};
const PROPERTIES = {below: 'a', own: 'b', above: 'c'};

/** Another image at each integer zoom, for all features or from the data of the features. */
const STEPPED = ['step', ['zoom'], 'a', 5, 'b', 6, 'c'];
const STEPPED_BY_FEATURE = [
  'step', ['zoom'], ['get', 'below'], 5, ['get', 'own'], 6, ['get', 'above']
];

type Shape = 'lines' | 'a building';

/** Lines, or a building in a pitched view: the roof and a wall. The places are pixels at zoom 5. */
function getScene(shape: Shape, pattern: unknown): FadeScene {
  const isLine = shape === 'lines';
  const shapes = isLine
    ? [
        [[-64, -20], [64, -20]],
        [[-64, 30], [0, 6], [64, 40]]
      ]
    : [[[-50, -30], [40, -30], [40, 45], [-50, 45], [-50, -30]]];
  return {
    layer: isLine
      ? {type: 'line', paint: {'line-width': 16, 'line-pattern': pattern}}
      : {
          type: 'fill-extrusion',
          paint: {'fill-extrusion-height': 90000, 'fill-extrusion-pattern': pattern}
        },
    features: shapes.map(places => ({
      type: 'Feature',
      properties: PROPERTIES,
      geometry: isLine
        ? {type: 'LineString', coordinates: places.map(toLngLat)}
        : {type: 'Polygon', coordinates: [places.map(toLngLat)]}
    })),
    images: IMAGES,
    pitch: isLine ? 0 : 50
  };
}

/**
 * The most that a frame can differ from MapLibre GL JS, as a share of its ink. Measured on an Apple M5: 0.0002
 * to 0.021. Without the fade: 0.18 to 1.12.
 */
const TOLERANCE = 0.035;

describe(`${deviceType}: cross-fade of line-pattern and fill-extrusion-pattern`, () => {
  test.each<[Shape]>([['lines'], ['a building']])('draws %s at rest', async shape => {
    const scene = getScene(shape, STEPPED_BY_FEATURE);
    const expected = await drawMapLibre(scene, [5.9], 0);
    const image = await drawTile(scene, [{zoom: 5.9, now: 300}]);
    expect(getDifference(expected, image)).toBeLessThan(TOLERANCE);
  });

  test.each<[string, Shape, number, number, unknown]>([
    ['one image', 'lines', 4.9, 5.1, 'a'],
    ['one image', 'a building', 6.2, 5.5, 'a'],
    ['the images of features', 'lines', 4.9, 5.1, STEPPED_BY_FEATURE],
    ['the images of features', 'lines', 6.2, 5.9, STEPPED_BY_FEATURE],
    ['the images of features', 'a building', 4.9, 5.5, STEPPED_BY_FEATURE],
    ['the images of features', 'a building', 6.2, 5.9, STEPPED_BY_FEATURE],
    // MapLibre GL JS does not have the image of the zoom below in a tile. For a building, it draws the new
    // image in its place. For a line after a zoom in, it reads wrong parts of the images.
    ['an image for each zoom', 'lines', 6.2, 5.5, STEPPED],
    ['an image for each zoom', 'a building', 4.9, 5.1, STEPPED]
  ])('mixes %s of %s from zoom %s to %s', async (_name, shape, before, zoom, pattern) => {
    const scene = getScene(shape, pattern);
    const expected = await drawMapLibre(scene, [before, zoom]);
    const image = await drawTile(scene, [{zoom: before}, {zoom}]);
    expect(getDifference(expected, image)).toBeLessThan(TOLERANCE);
  });

  test.each<[Shape]>([['lines'], ['a building']])('mixes the images of %s on a globe', async shape => {
    // On a globe with a pitch, MapLibre GL JS draws the images of other zooms.
    const scene = {...getScene(shape, STEPPED_BY_FEATURE), isGlobe: true, pitch: 0};
    const expected = await drawMapLibre(scene, [4.9, 5.5]);
    const image = await drawTile(scene, [{zoom: 4.9}, {zoom: 5.5}]);
    expect(getDifference(expected, image)).toBeLessThan(2 * TOLERANCE);
  });

  test.each<[Shape]>([['lines'], ['a building']])(
    'after the fade, shows only the images of the zoom of %s and draws no more frames',
    async shape => {
      const scene = getScene(shape, STEPPED_BY_FEATURE);
      const during = await drawTile(scene, [{zoom: 4.9}, {zoom: 5.1}, {zoom: 5.1, now: 200}]);
      expect(getDeck().needsRedraw()).not.toBe(false);
      const after = await drawTile(scene, [{zoom: 4.9}, {zoom: 5.1}, {zoom: 5.1, now: 300}]);
      await expect.poll(() => getDeck().needsRedraw()).toBe(false);
      expect(getDifference(during, after)).toBeGreaterThan(0.1);
      expect(getDifference(after, await drawTile(scene, [{zoom: 5.1, now: 300}]))).toBe(0);
    }
  );

  test('fades lines from the image of the zoom below that MapLibre GL JS does not have', async () => {
    const views = [{zoom: 4.9}, {zoom: 5.1}];
    const expected = await drawTile(getScene('lines', STEPPED_BY_FEATURE), views);
    expect(getDifference(expected, await drawTile(getScene('lines', STEPPED), views))).toBe(0);
  });

  test.each<[Shape]>([['lines'], ['a building']])(
    'draws %s with the same mix from the sublayers of the zoom before',
    async shape => {
      // A tile can keep them for some frames after the view crosses an integer zoom.
      const scene = getScene(shape, STEPPED_BY_FEATURE);
      for (const [before, zoom, tileZoom] of [[4.9, 5.25, 4], [6.1, 5.75, 6]]) {
        const expected = await drawTile(scene, [{zoom: before}, {zoom}]);
        const image = await drawTile(scene, [{zoom: before}, {zoom, tileZoom}]);
        expect(getDifference(expected, image)).toBeLessThan(0.01);
      }
    }
  );
});
