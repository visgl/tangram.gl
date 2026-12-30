// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  MapView,
  WebMercatorViewport,
  _GlobeView as GlobeView,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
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
 * The tests of the edges of vector tiles on a globe, for one GPU backend. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * The features of a tile go on past its edges, in the buffer: 128 pixels in the tiles of a `geojson`
 * source. Each tile draws only its own part, so a translucent feature has one color.
 */

/** Red at an opacity of 0.4 on a white page. */
const TRANSLUCENT_RED = [255, 153, 153];
const FILL = {type: 'fill', paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4}};
/** Without its outline, a fill shows the gaps between its triangles. */
const FILL_ONLY = {type: 'fill', paint: {...FILL.paint, 'fill-antialias': false}};
const LINE = {type: 'line', paint: {'line-color': '#ff0000', 'line-opacity': 0.4, 'line-width': 16}};

const polygon = (ring: number[][]) => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'Polygon', coordinates: [ring]}
});
const box = (west: number, south: number, east: number, north: number) =>
  polygon([[west, south], [east, south], [east, north], [west, north], [west, south]]);
const lines = (...coordinates: number[][][]) => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'MultiLineString', coordinates}
});
/** A polygon that covers the views of these tests at longitudes near 0. */
const COVER = box(-70, -70, 70, 70);

/** The number of pixels for which `isCounted` is true. */
function countPixels(
  image: ImageData,
  isCounted: (color: number[], x: number, y: number) => boolean
): number {
  let count = 0;
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (isCounted(pixel(image, x, y), x, y)) {
        count++;
      }
    }
  }
  return count;
}

/** Whether a color is as dark as two layers of the translucent red. */
const isDouble = ([, green]: number[]) => green < 100;
const isTranslucentRed = (color: number[]) =>
  color.every((value, channel) => Math.abs(value - TRANSLUCENT_RED[channel]) <= 2);
const isWhite = ([, green]: number[]) => green > 252;
const isRed = ([red, green]: number[]) => red > 252 && green < 3;

/** A PNG image with one color, or with the color that `getColor` returns for each pixel. */
async function createPng(size: number, getColor: (x: number, y: number) => number[]): Promise<Blob> {
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  for (let index = 0; index < size * size; index++) {
    image.data.set([...getColor(index % size, Math.floor(index / size)), 255], index * 4);
  }
  context.putImageData(image, 0, 0);
  return canvas.convertToBlob({type: 'image/png'});
}

/** A DEM tile of hills that are 2,000 meters high, encoded as terrarium. */
export const createDemTile = () =>
  createPng(256, (x, y) => {
    const turn = (2 * Math.PI) / 256;
    const elevation = 1000 + 1000 * Math.sin(x * turn) * Math.sin(y * turn);
    const value = Math.floor(elevation) + 32768;
    return [value >> 8, value & 255, 0];
  });

/** Registers the tests of the tile edges on a globe for one GPU backend. */
export function defineGlobeTileClipTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  type DrawOptions = {
    /** Changes of the camera. Four tiles of zoom level 3 meet at longitude and latitude 0. */
    camera?: Record<string, unknown>;
    /** More properties of the GeoJSON source. */
    source?: Record<string, unknown>;
    /** More properties of the style. */
    style?: Record<string, unknown>;
    /** More sources of the style. */
    sources?: Record<string, unknown>;
    /** The content of the URLs of the style that end with a name. */
    files?: Record<string, BodyInit>;
    /** The features of each tile of a vector source, in tile coordinates from 0 to 1. */
    tile?: unknown[];
    /** Props of the view, such as its position on the canvas. */
    view?: Record<string, unknown>;
    pixelRatio?: RenderView['pixelRatio'];
  };

  /** Draws one style layer over `data`, on a white page. */
  const draw = (
    mode: 'map' | 'globe',
    layer: Record<string, unknown>,
    data: unknown,
    {camera, source, style, sources, files, tile, view, pixelRatio}: DrawOptions = {}
  ) =>
    render(
      [
        new BasemapLayer({
          id: 'basemap',
          mode,
          style: {
            version: 8,
            ...style,
            sources: {data: {type: 'geojson', data, ...source}, ...sources},
            layers: [
              {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
              {id: 'layer', source: 'data', ...layer}
            ]
          },
          ...(tile && {fetch: async () => tile}),
          ...(files && {
            loadOptions: {
              fetch: async (url: string) => {
                const name = Object.keys(files).find(ending => url.endsWith(ending));
                return new Response(name ? files[name] : null, {status: name ? 200 : 404});
              }
            }
          })
        } as any)
      ],
      {
        view:
          mode === 'map'
            ? new MapView({id: 'view', ...view})
            : new GlobeView({id: 'view', resolution: 10, ...view}),
        viewState: {longitude: 0, latitude: 0, zoom: 3, ...camera},
        pixelRatio
      }
    );

  describe.each(['map', 'globe'] as const)(`${deviceType}: tile edges on a %s`, mode => {
    test('a translucent fill has one color', async () => {
      const image = await draw(mode, FILL, COVER);
      expectColor(pixel(image, SIZE / 2, SIZE / 2), TRANSLUCENT_RED);
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });

    test('translucent lines have one color', async () => {
      // One line on the edge between the tiles, and one across a corner of the tiles.
      const image = await draw(mode, LINE, lines([[-60, 0], [60, 0]], [[-60, -63], [60, 57]]));
      expectColor(pixel(image, 10, SIZE / 2 - 3), TRANSLUCENT_RED);
      expectColor(pixel(image, 10, SIZE / 2 + 3), TRANSLUCENT_RED);
      const doubles = countPixels(image, isDouble);
      // The two lines are one feature and overlap where they cross: only there is the color darker.
      expect(doubles).toBeGreaterThan(200);
      expect(doubles).toBeLessThan(700);
    });

    test('the dashes of two tiles do not overlap', async () => {
      const paint = {...LINE.paint, 'line-width': 8, 'line-dasharray': [2, 1]};
      const image = await draw(mode, {type: 'line', paint}, lines([[-60, -5], [60, 5]]));
      expect(countPixels(image, isTranslucentRed)).toBeGreaterThan(400);
      expect(countPixels(image, isDouble)).toBe(0);
    });

    test('the caps at the ends of a buffer are not in the gap of a line', async () => {
      const paint = {...LINE.paint, 'line-width': 8, 'line-gap-width': 40};
      const layout = {'line-cap': 'round'};
      // The buffer of the tile west of the prime meridian ends in the middle of the view.
      const camera = {longitude: 11.25};
      const image = await draw(mode, {type: 'line', layout, paint}, lines([[-60, 0], [60, 0]]), {camera});
      const center = SIZE / 2;
      expectColor(pixel(image, center, center - 24), TRANSLUCENT_RED);
      expectColor(pixel(image, center, center + 24), TRANSLUCENT_RED);
      expect(countPixels(image, (color, _x, y) => Math.abs(y - center) < 18 && !isWhite(color))).toBe(0);
      expect(countPixels(image, isDouble)).toBe(0);
    });

    test('a translucent pattern has one color', async () => {
      const paint = {'fill-pattern': 'red', 'fill-opacity': 0.4};
      const image = await draw(mode, {type: 'fill', paint}, COVER, {
        style: {sprite: 'https://sprites.test/sprite'},
        files: {
          '.json': JSON.stringify({red: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}}),
          '.png': await createPng(8, () => [255, 0, 0])
        }
      });
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });

    test('a fill has no outline where the buffer of a tile ends', async () => {
      const paint = {'fill-color': 'transparent', 'fill-outline-color': '#ff0000'};
      const camera = {longitude: 22.5, zoom: 2.3};
      const image = await draw(mode, {type: 'fill', paint}, COVER, {camera});
      expect(countPixels(image, color => !isWhite(color))).toBe(0);
    });

    test('a polygon that is narrower than a pixel draws a line', async () => {
      const river = polygon([[-60, -40], [60, 39], [60, 39.01], [-60, -39.99], [-60, -40]]);
      const image = await draw(mode, {type: 'fill', paint: {'fill-color': '#ff0000'}}, river);
      const indices = Array.from({length: SIZE}, (_, index) => index);
      const emptyColumns = indices.filter(x => indices.every(y => pixel(image, x, y)[1] > 128));
      expect(emptyColumns).toEqual([]);
    });

    test('a polygon that is narrower than a pixel draws a line with its pattern', async () => {
      const river = polygon([[-60, -40], [60, 39], [60, 39.01], [-60, -39.99], [-60, -40]]);
      const image = await draw(mode, {type: 'fill', paint: {'fill-pattern': 'stripes'}}, river, {
        style: {sprite: 'https://sprites.test/sprite'},
        files: {
          '.json': JSON.stringify({stripes: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1}}),
          '.png': await createPng(16, x => (x < 8 ? [255, 0, 0] : [0, 0, 255]))
        }
      });
      const indices = Array.from({length: SIZE}, (_, index) => index);
      // A stripe of the image starts at longitude 0, in the center. The outline has no pixel center in
      // the fill, and fades with the distance: its darkest pixel in a column is at half a pixel at most.
      for (const x of indices.filter(index => Math.abs(index - SIZE / 2) < 40)) {
        const [red, , blue] = [0, 1, 2].map(channel =>
          Math.min(...indices.map(y => pixel(image, x, y)[channel]))
        );
        const place = (((x - SIZE / 2) % 16) + 16) % 16;
        // At the edge of a stripe, a pixel shows both colors. On a globe, the stripes are narrower away
        // from the center.
        if (Math.min(place % 8, 7 - (place % 8)) < 2) continue;
        expect(place < 8 ? blue : red, `column ${x}`).toBeLessThan(140);
        expect(place < 8 ? red : blue, `column ${x}`).toBe(255);
      }
    });

    test('a translucent fill on a terrain has one color', async () => {
      // A tile of the surface, whose source ends at level 5, has the size of 16 tiles of the fill.
      const image = await draw(mode, FILL, COVER, {
        camera: {longitude: 22.5, latitude: 41, zoom: 7, pitch: 40, bearing: 30},
        style: {terrain: {source: 'dem'}},
        sources: {
          dem: {
            type: 'raster-dem',
            tiles: ['https://dem.test/{z}/{x}/{y}.png'],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 5
          }
        },
        files: {'.png': await createDemTile()}
      });
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });
  });

  describe(`${deviceType}: a map`, () => {
    // The outline goes across the edge between two tiles in the center of the view. Both tiles have the
    // line there, with their buffers.
    test.each([
      ['a color', {'fill-color': '#ff0000'}],
      ['a pattern', {'fill-pattern': 'red'}]
    ])('the outline of a translucent fill with %s has one color', async (_title, paint) => {
      // The north edge is 20 pixels from the equator, between two rows of pixels. As in MapLibre, the
      // outline draws the row south of it, which is in the fill.
      const north = (Math.atan(Math.sinh((2 * Math.PI * 20) / (512 * 2 ** 3))) * 180) / Math.PI;
      const layer = {type: 'fill', paint: {...paint, 'fill-opacity': 0.4}};
      const image = await draw('map', layer, box(-60, -40, 60, north), {
        style: {sprite: 'https://sprites.test/sprite'},
        files: {
          '.json': JSON.stringify({red: {x: 0, y: 0, width: 8, height: 8, pixelRatio: 1}}),
          '.png': await createPng(8, () => [255, 0, 0])
        }
      });
      const row = SIZE / 2 - 20;
      // Half a pixel from the line, the outline has half of the opacity, over the fill.
      const color = [255, 122, 122];
      const others = Array.from({length: SIZE}, (_, x) => ({x, color: pixel(image, x, row)})).filter(
        actual => actual.color.some((value, channel) => Math.abs(value - color[channel]) > 3)
      );
      expect(others).toEqual([]);
      expectColor(pixel(image, 10, row - 1), [255, 255, 255]);
      expectColor(pixel(image, 10, row + 1), TRANSLUCENT_RED);
    });

    // A vertex can be nearer to the edge than the center of its pixel, which is in the tile too.
    test.each([
      ['of a fill', {'fill-color': '#ff0000'}],
      ['without a fill', {'fill-color': 'transparent', 'fill-outline-color': '#ff0000'}]
    ])('the outline %s next to the edge of a tile without a buffer is complete', async (_title, paint) => {
      const tileSize = 512;
      const pixels = (value: number) => value / tileSize;
      const triangle = (x: number, y: number, isReversed: boolean) => {
        const ring = [[0, 0], [-20, 15], [0, 20], [0, 0]].map(vertex => [
          pixels(x + 0.25 + vertex[0]),
          pixels(y + 0.125 + vertex[1])
        ]);
        return {...polygon(isReversed ? ring.reverse() : ring), properties: {layerName: 'land'}};
      };
      const down = 24;
      // The north edge of the tile is 63.4375 pixels from the top of the view.
      const camera = {latitude: (-0.5625 / (tileSize * 2 ** 3)) * 360};
      const image = await draw('map', {type: 'fill', 'source-layer': 'land', paint}, null, {
        camera,
        source: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], data: undefined},
        tile: [25, 55].flatMap((x, index) => [
          triangle(x, 0, index > 0),
          triangle(x, down, index > 0)
        ])
      });
      const [top, center] = [Math.floor(SIZE / 2 - 0.5625), SIZE / 2];
      let drawn = 0;
      const different: string[] = [];
      for (let y = top; y < top + down - 2; y++) {
        for (let x = center; x < SIZE; x++) {
          const [actual, expected] = [pixel(image, x, y), pixel(image, x, y + down)];
          drawn += isWhite(expected) ? 0 : 1;
          if (actual.some((value, channel) => Math.abs(value - expected[channel]) > 3)) {
            different.push(`${x - center},${y - top}: ${actual}, not ${expected}`);
          }
        }
      }
      expect(drawn).toBeGreaterThan(80);
      expect(different).toEqual([]);
    });
  });

  describe(`${deviceType}: a pitched map`, () => {
    // The ground at the edge between two tiles recedes by six percent from one row of pixels to the next.
    test('the outline next to the edge of a tile without a buffer has the place of its pixels', async () => {
      const camera = {latitude: -0.568, pitch: 85};
      const viewport = new WebMercatorViewport({width: SIZE, height: SIZE, longitude: 0, zoom: 3, ...camera});
      const row = SIZE / 2 - 1;
      const [, edge] = viewport.project([0, 0]);
      // The centers of the row are inside the tile south of the edge.
      expect(row + 0.5 - edge).toBeGreaterThan(0.04);
      expect(row + 0.5 - edge).toBeLessThan(0.05);
      const [west, north, east, south] = [4, 0.125, 60, 100].map(pixels => pixels / 512);
      const paint = {'fill-color': 'transparent', 'fill-outline-color': '#ff0000'};
      const image = await draw('map', {type: 'fill', 'source-layer': 'land', paint}, null, {
        camera,
        source: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], data: undefined},
        tile: [{...box(west, south, east, north), properties: {layerName: 'land'}}]
      });
      const others = Array.from({length: 48}, (_, index) => SIZE / 2 + 6 + index).filter(
        x => !isRed(pixel(image, x, row))
      );
      expect(others).toEqual([]);
    });
  });

  describe(`${deviceType}: a globe`, () => {
    // The view shows the middle of an edge between two rows of tiles. The straight line between the
    // corners of a tile is 33 pixels from the parallel there.
    test.each([
      ['a view from above', {}],
      ['a tilted view', {pitch: 40}],
      ['a turned view', {pitch: 40, bearing: 60}]
    ])('a fill with a small buffer has no gaps in %s', async (_title, camera) => {
      const image = await draw('globe', FILL_ONLY, COVER, {
        camera: {longitude: 22.5, latitude: 41, ...camera},
        source: {buffer: 4}
      });
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });

    test('a fill without a buffer has no gaps', async () => {
      const image = await draw('globe', FILL_ONLY, COVER, {
        camera: {longitude: 22.5, latitude: 41, pitch: 40, bearing: 60},
        source: {buffer: 0}
      });
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });

    // The features of a vector tile show whether it has a buffer.
    test.each([
      ['with', 1 / 64],
      ['without', 0]
    ])('a fill of vector tiles %s a buffer has one color', async (_title, buffer) => {
      const feature = box(-buffer, -buffer, 1 + buffer, 1 + buffer);
      const image = await draw('globe', {...FILL_ONLY, 'source-layer': 'land'}, null, {
        camera: {longitude: 22.5, latitude: 41, pitch: 40, bearing: 60},
        source: {type: 'vector', tiles: ['https://tiles.test/{z}/{x}/{y}.mvt'], data: undefined},
        tile: [{...feature, properties: {layerName: 'land'}}]
      });
      expect(countPixels(image, color => !isTranslucentRed(color))).toBe(0);
    });

    // The position of a viewport can be between two pixels, and a pixel can be a part of a CSS pixel.
    test.each([1, 1.5, 2])('a view inside the canvas has no gaps with %d pixels per CSS pixel', async pixelRatio => {
      const image = await draw('globe', FILL_ONLY, COVER, {
        view: {x: 20.4, y: 10.7, width: 80.5, height: 90.3},
        camera: {longitude: 22.5, latitude: 41, bearing: 30},
        source: {buffer: 4},
        pixelRatio
      });
      expect(image.width).toBe(SIZE * pixelRatio);
      const isInside = (x: number, y: number) =>
        x > 22 * pixelRatio && x < 99 * pixelRatio && y > 12 * pixelRatio && y < 99 * pixelRatio;
      expect(isTranslucentRed(pixel(image, 60 * pixelRatio, 60 * pixelRatio))).toBe(true);
      expect(countPixels(image, (color, x, y) => isInside(x, y) && !isTranslucentRed(color))).toBe(0);
    });

    // The one tile of zoom level 0 draws both sides of the antimeridian, and its buffer repeats a part of
    // each side. The largest buffer repeats the whole world on each side.
    test.each([128, 512])('a translucent fill has one color across the antimeridian with a buffer of %d', async buffer => {
      const image = await draw('globe', FILL, box(100, -60, 260, 60), {
        camera: {longitude: 175, zoom: 0.6},
        source: {buffer}
      });
      // The corners of the canvas show the page behind the globe.
      const isInside = (x: number, y: number) => Math.hypot(x - SIZE / 2, y - SIZE / 2) < 70;
      expect(countPixels(image, (color, x, y) => isInside(x, y) && !isTranslucentRed(color))).toBe(0);
    });

    test('a stroke has no gaps where it goes on past the horizon', async () => {
      // All of the stroke is past the horizon. The view shows it from the side: it covers a pixel.
      const stroke = {type: 'line', paint: {'line-color': '#ff0000', 'line-width': 10, 'line-offset': -22}};
      const image = await draw('globe', stroke, lines([[60, 60], [60, -60]]), {
        camera: {longitude: 0, latitude: 0, zoom: -0.6}
      });
      /** The strongest color of the stroke in a row of pixels. */
      const getRowColor = (y: number) =>
        Math.min(...Array.from({length: SIZE}, (_, x) => pixel(image, x, y)[1]));
      const colors = Array.from({length: 64}, (_, index) => getRowColor(32 + index));
      expect(Math.max(...colors)).toBeLessThan(200);
    });

    test.each([
      ['a view', 11000, {zoom: 2}, {}],
      ['an orthographic view', 8000, {zoom: 0}, {orthographic: true}]
    ])('nothing of the far side is drawn through a tile in %s', async (_title, minimum, camera, view) => {
      const image = await draw('globe', FILL, box(-180, -84, 180, 84), {
        camera: {longitude: 100, latitude: 30, pitch: 60, bearing: 45, ...camera},
        view
      });
      expect(countPixels(image, isTranslucentRed)).toBeGreaterThan(minimum);
      // Darker than one layer of the color. On WebGL, the horizon has pixels of part of a layer.
      expect(countPixels(image, ([, green]) => green < TRANSLUCENT_RED[1] - 3)).toBe(0);
    });

    test('an extrusion draws only in the tiles that it touches, without walls at the end of a buffer', async () => {
      // Tiles of zoom level 3 meet at longitude 45, and the buffer of the western tile ends at longitude
      // 47.8. The first building is completely in this buffer. The second one is in both tiles, and the
      // buffer ends in its courtyard. The view is from the east.
      const courtyard = box(43, 8, 53, 13);
      courtyard.geometry.coordinates.push([[44, 9.5], [44, 11.5], [50.5, 11.5], [50.5, 9.5], [44, 9.5]]);
      const buildings = {
        type: 'FeatureCollection',
        features: [
          {...box(45.4, 14, 47.6, 16), properties: {height: 20_000}},
          {...courtyard, properties: {height: 100_000}}
        ]
      };
      const paint = {
        'fill-extrusion-color': '#ff0000',
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-opacity': 0.4
      };
      const camera = {longitude: 48, latitude: 11, zoom: 3, pitch: 60, bearing: -90};
      const image = await draw('globe', {type: 'fill-extrusion', paint}, buildings, {
        camera,
        source: {buffer: 32}
      });
      const viewport = new GlobeViewport({width: SIZE, height: SIZE, resolution: 10, ...camera});
      const getPixel = (position: number[]) => viewport.project(position).slice(0, 2).map(Math.floor);
      const getColor = (position: number[]) => pixel(image, getPixel(position)[0], getPixel(position)[1]);
      // The first roof has the color of the second one, at a place that is not in the buffer.
      const [, green] = getColor([46.5, 15, 20_000]);
      const [, expectedGreen] = getColor([52.8, 10.5, 100_000]);
      expect(expectedGreen).toBeLessThan(200);
      expect(Math.abs(green - expectedGreen)).toBeLessThan(5);
      // The roof on both sides of the courtyard, and the ground in it. A wall at the end of the buffer
      // would be in front of this ground.
      expect(isWhite(getColor([47.4, 8.7, 100_000]))).toBe(false);
      expect(isWhite(getColor([47.4, 12.3, 100_000]))).toBe(false);
      const [column, near] = getPixel([48.8, 10.5]);
      const [, far] = getPixel([44.5, 10.5]);
      const isGround = (x: number, y: number) => x === column && y > far && y < near;
      expect(countPixels(image, (color, x, y) => isGround(x, y) && !isWhite(color))).toBe(0);
    });

    test('a hole of a fill stays open where the tiles cut it', async () => {
      // Tiles of zoom level 3 meet at longitude 45. The buffers end at longitudes 43.6 and 46.4, in the hole.
      const hole = [[40, 7], [40, 14], [50, 14], [50, 7], [40, 7]];
      const polygon = box(36, 4, 54, 17);
      polygon.geometry.coordinates.push(hole);
      const camera = {longitude: 45, latitude: 10.5, zoom: 3};
      const image = await draw('globe', FILL, polygon, {camera, source: {buffer: 16}});
      const viewport = new GlobeViewport({width: SIZE, height: SIZE, resolution: 10, ...camera});
      const getColor = (position: number[]) => {
        const [x, y] = viewport.project(position).map(Math.floor);
        return pixel(image, x, y);
      };
      for (let longitude = 40.5; longitude < 50; longitude += 0.5) {
        for (let latitude = 7.5; latitude < 14; latitude += 0.5) {
          const color = getColor([longitude, latitude]);
          expect(isWhite(color), `${longitude}, ${latitude} is in the hole`).toBe(true);
        }
        // The fill is around the hole.
        expect(isTranslucentRed(getColor([longitude, 5.5]))).toBe(true);
        expect(isTranslucentRed(getColor([longitude, 15.5]))).toBe(true);
      }
    });
  });
}
