// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  DirectionalLight,
  LightingEffect,
  MapView,
  FirstPersonView,
  WebMercatorViewport,
  _GlobeView as GlobeView,
  type View
} from '@deck.gl/core';
import {
  ClipExtension,
  DataFilterExtension,
  MaskExtension,
  _TerrainExtension as TerrainExtension
} from '@deck.gl/extensions';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {FillOutlineLayer} from '../src/fill-outline-layer';
import {BasemapLayer} from '../src/basemap-layer';
import {getPatternAtlas} from '../src/fill-pattern';
import {getBasemapLayers} from '../src/index';
import type {SpriteAtlas} from '../src/sprite';
import {
  type BackendPaintTestOptions,
  type RenderView,
  createBackendRenderer,
  pixel,
  SIZE
} from './backend-paint-tests';

/**
 * The tests of `fill-pattern`, `fill-translate` and the outline of a fill, for one GPU backend. The
 * browser suite of this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

export const CENTER = SIZE / 2;

/**
 * A sprite with `quadrants`: an image split into red (top left), blue (top right), green (bottom
 * left) and black (bottom right) squares of `cell` atlas pixels, at `pixelRatio`.
 */
export async function createQuadrantSprite(cell: number, pixelRatio = 1): Promise<SpriteAtlas> {
  const size = cell * 2;
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext('2d')!;
  for (const [x, y, color] of [
    [0, 0, 'rgb(255, 0, 0)'],
    [cell, 0, 'rgb(0, 0, 255)'],
    [0, cell, 'rgb(0, 255, 0)'],
    [cell, cell, 'rgb(0, 0, 0)']
  ] as const) {
    context.fillStyle = color;
    context.fillRect(x, y, cell, cell);
  }
  return {
    id: 'default',
    image: await createImageBitmap(canvas),
    mapping: {
      quadrants: {
        x: 0,
        y: 0,
        width: size,
        height: size,
        mask: false,
        pixelRatio
      }
    }
  };
}

/**
 * A sprite with `bar`: an SDF image of 16 x 16 pixels, whose shape is its columns 4 to 11. Its color,
 * which must not show, is green.
 */
export async function createSdfSprite(): Promise<SpriteAtlas> {
  const image = new ImageData(16, 16);
  for (let index = 0; index < 256; index++) {
    // The alpha channel is 192 at the edge, and falls by 32 for each pixel of distance.
    const distance = Math.abs((index % 16) + 0.5 - 8) - 4;
    image.data.set([0, 255, 0, 192 - distance * 32], index * 4);
  }
  return {
    id: 'default',
    image: await createImageBitmap(image),
    mapping: {bar: {x: 0, y: 0, width: 16, height: 16, mask: true, pixelRatio: 1}}
  };
}

/** A polygon from `west` to `east` and `south` to `north`, in degrees. */
export function box(west: number, south: number, east: number, north: number) {
  return {
    type: 'Feature',
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [west, south],
          [east, south],
          [east, north],
          [west, north],
          [west, south]
        ]
      ]
    },
    properties: {}
  };
}

/** The sublayers that a fill (or an extrusion) style layer draws for one tile of `features`. */
export function fillTile(
  paint: Record<string, unknown>,
  features: unknown[],
  {
    zoom,
    mode = 'map',
    spriteAtlases = [],
    type = 'fill',
    props = {}
  }: {
    zoom: number;
    mode?: 'map' | 'globe';
    spriteAtlases?: SpriteAtlas[];
    type?: 'fill' | 'fill-extrusion';
    /** Props of the tile layer, such as extensions with their props. */
    props?: Record<string, unknown>;
  }
) {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode,
    zoom,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {
        tiles: {
          type: 'vector',
          tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']
        }
      },
      layers: [{id: 'fill', type, source: 'tiles', paint}]
    } as any
  });
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  // The props that the tile layer passes to each tile.
  return vectorLayer.props.renderSubLayers({
    pickable: false,
    visible: true,
    opacity: 1,
    modelMatrix: null,
    coordinateSystem: 'default',
    coordinateOrigin: [0, 0, 0],
    extensions: [],
    highlightedObjectIndex: -1,
    highlightColor: [0, 0, 128, 128],
    wrapLongitude: false,
    ...props,
    id: 'test-tiles-tile',
    data: features,
    tile: {index: {x: 0, y: 0, z: Math.floor(zoom)}}
  });
}

/** The number of pixels that differ by more than `tolerance` in a channel. */
function countDifferentPixels(actual: ImageData, expected: ImageData, tolerance = 2): number {
  let count = 0;
  for (let i = 0; i < expected.data.length; i += 4) {
    const isSame = [0, 1, 2, 3].every(
      channel => Math.abs(actual.data[i + channel] - expected.data[i + channel]) <= tolerance
    );
    if (!isSame) count++;
  }
  return count;
}

const RED = [255, 0, 0];
const BLUE = [0, 0, 255];
const GREEN = [0, 255, 0];
const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

function expectPatternColor(actual: number[], expected: number[], tolerance = 8) {
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(actual[i] - expected[i]), `${actual} vs ${expected}`).toBeLessThanOrEqual(
      tolerance
    );
  }
}

/**
 * Checks that the quadrant pattern repeats every `period` screen pixels in x and y from the
 * canvas center, which lies on a corner of the pattern: the world origin is at the canvas center,
 * and the pattern is anchored to it.
 */
function expectQuadrants(image: ImageData, period: number) {
  const quarter = Math.floor(period / 4);
  const at = (cellX: number, cellY: number) =>
    pixel(
      image,
      Math.floor(CENTER + cellX * period + quarter),
      Math.floor(CENTER + cellY * period + quarter)
    );
  const atRight = (cellX: number, cellY: number) =>
    pixel(
      image,
      Math.floor(CENTER + cellX * period + period / 2 + quarter),
      Math.floor(CENTER + cellY * period + quarter)
    );
  const atBottom = (cellX: number, cellY: number) =>
    pixel(
      image,
      Math.floor(CENTER + cellX * period + quarter),
      Math.floor(CENTER + cellY * period + period / 2 + quarter)
    );
  for (const [cellX, cellY] of [
    [0, 0],
    [1, 0],
    [-1, 1],
    [-2, -2]
  ]) {
    expectPatternColor(at(cellX, cellY), RED);
    expectPatternColor(atRight(cellX, cellY), BLUE);
    expectPatternColor(atBottom(cellX, cellY), GREEN);
  }
}

/**
 * Checks the quadrant pattern's edges to the pixel, on the center row of the top quadrants: the
 * first and last pixel of each red and blue cell.
 */
function expectQuadrantEdges(image: ImageData, period: number) {
  const half = period / 2;
  const y = CENTER + Math.floor(half / 2);
  for (const cell of [-2, -1, 0, 1]) {
    const x = CENTER + cell * period;
    expectPatternColor(pixel(image, x, y), RED);
    expectPatternColor(pixel(image, x + half - 1, y), RED);
    expectPatternColor(pixel(image, x + half, y), BLUE);
    expectPatternColor(pixel(image, x + period - 1, y), BLUE);
  }
}

const WORLD = [box(-170, -80, 170, 80)];

/** The start and the end of a line, in pixels from the lower left corner of the canvas. */
type Segment = [number[], number[]];

/**
 * 256 short lines, each in its own cell of 8 pixels. The ends are at multiples of 1/8 pixel, so many of
 * them are exactly on the edge of the diamond of a pixel.
 */
function createSegments(): Segment[] {
  let seed = 7;
  const getRandom = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const getOffset = () => 1.5 + Math.floor(getRandom() * 40) / 8;
  return Array.from({length: 256}, (_, index) => {
    const x = (index % 16) * 8;
    const y = Math.floor(index / 16) * 8;
    return [
      [x + getOffset(), y + getOffset()],
      [x + getOffset(), y + getOffset()]
    ];
  });
}

/**
 * The opacity of each pixel, from the lower left corner, for lines that no pixel shares. The pixels are
 * those of the diamond exit rule (section 3.5.1 of the OpenGL ES 3.0 specification), and the opacity is
 * that of MapLibre GL JS, with the distance from the line.
 */
function getAliasedLineOpacities(segments: Segment[]): number[] {
  const opacities = new Array<number>(SIZE * SIZE).fill(0);
  const getLength = (x: number, y: number) => Math.abs(x) + Math.abs(y);
  // The specification moves the ends by -(e, e^2).
  const E = 2 ** -20;
  for (const [start, end] of segments) {
    const cellX = Math.floor(start[0] / 8) * 8;
    const cellY = Math.floor(start[1] / 8) * 8;
    for (let y = cellY; y < cellY + 8; y++) {
      for (let x = cellX; x < cellX + 8; x++) {
        // The ends from the center of the pixel.
        const ax = start[0] - x - 0.5 - E;
        const ay = start[1] - y - 0.5 - E * E;
        const bx = end[0] - x - 0.5 - E;
        const by = end[1] - y - 0.5 - E * E;
        const distances = [getLength(ax, ay)];
        if (ax * bx < 0) {
          distances.push(Math.abs(ay - (ax * (by - ay)) / (bx - ax)));
        }
        if (ay * by < 0) {
          distances.push(Math.abs(ax - (ay * (bx - ax)) / (by - ay)));
        }
        if (getLength(bx, by) >= 0.5 && Math.min(...distances) < 0.5) {
          const distance = Math.min(Math.abs(ax * by - ay * bx) / Math.hypot(bx - ax, by - ay), 1);
          opacities[y * SIZE + x] = 1 - distance * distance * (3 - 2 * distance);
        }
      }
    }
  }
  return opacities;
}

/** Registers the tests of `fill-pattern`, `fill-translate` and fill outlines for one GPU backend. */
export function defineFillStyleTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const draw = createBackendRenderer(options);
  /** Renders layers centered at longitude/latitude 0, 0. */
  const render = (
    layers: unknown,
    viewState: {zoom: number; [key: string]: number},
    view: View = new MapView({id: 'fill-test'}),
    options: Pick<RenderView, 'update' | 'inspect'> = {}
  ) =>
    draw([layers], {
      view,
      viewState: {longitude: 0, latitude: 0, bearing: 0, pitch: 0, ...viewState},
      ...options
    });
  /** Degrees of longitude, and near the equator of latitude, per pixel at zoom 5. */
  const DEGREES_PER_PIXEL = 360 / (512 * 2 ** 5);
  /** Meters per pixel at the equator at zoom 5. */
  const METERS_PER_PIXEL = 40_075_017 / (512 * 2 ** 5);

  describe(`${deviceType}: fill-pattern`, () => {
    test('repeats the image at its CSS-pixel size, anchored to the world', async () => {
      const sprite = await createQuadrantSprite(8);
      const image = await render(
        fillTile({'fill-pattern': 'quadrants'}, WORLD, {
          zoom: 5,
          spriteAtlases: [sprite]
        }),
        {zoom: 5}
      );
      expectQuadrants(image, 16);
      expectQuadrantEdges(image, 16);
    });

    test('stays anchored to the world at a high zoom far from the origin', async () => {
      const zoom = 21;
      const worldSize = 512 * 2 ** zoom;
      // A center on a corner of the 16 px pattern: a whole number of patterns from the world's
      // top left corner.
      const x = 16 * 40_000_001;
      const y = 16 * 25_000_003;
      const longitude = (x / worldSize) * 360 - 180;
      const latitude = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / worldSize))) * 180) / Math.PI;
      const sprite = await createQuadrantSprite(8, 1);
      // A sprite with other images too, of sizes whose least common multiple is large.
      for (let size = 7; size < 60; size++) {
        sprite.mapping[`icon-${size}`] = {
          x: 0,
          y: 0,
          width: size,
          height: size,
          mask: false,
          pixelRatio: 1
        };
      }
      const delta = 0.0001;
      const image = await render(
        fillTile(
          {'fill-pattern': 'quadrants'},
          [box(longitude - delta, latitude - delta, longitude + delta, latitude + delta)],
          {zoom, spriteAtlases: [sprite]}
        ),
        {zoom, longitude, latitude}
      );
      expectQuadrants(image, 16);
      expectQuadrantEdges(image, 16);
    });

    test('draws no seam where the sprite packs another image next to the pattern', async () => {
      // A red image with black images packed against its right and bottom edges.
      const canvas = new OffscreenCanvas(16, 16);
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'rgb(0, 0, 0)';
      context.fillRect(0, 0, 16, 16);
      context.fillStyle = 'rgb(255, 0, 0)';
      context.fillRect(0, 0, 8, 8);
      const sprite: SpriteAtlas = {
        id: 'default',
        image: await createImageBitmap(canvas),
        mapping: {red: {x: 0, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}}
      };
      // Half a pixel off the pattern grid, so that pixels sample the pattern between two texels.
      const zoom = 5;
      const worldSize = 512 * 2 ** zoom;
      const longitude = ((worldSize / 2 + 0.5) / worldSize) * 360 - 180;
      const image = await render(
        fillTile({'fill-pattern': 'red'}, WORLD, {zoom, spriteAtlases: [sprite]}),
        {zoom, longitude, latitude: 0}
      );
      for (let x = CENTER - 16; x < CENTER + 16; x++) {
        for (const y of [CENTER - 5, CENTER, CENTER + 3]) {
          expectPatternColor(pixel(image, x, y), RED);
        }
      }
    });

    test('draws one of many large images, packed within the texture size limit', async () => {
      // 128 images of 128 x 128 pixels: in one row, with their borders, 16,640 pixels wide.
      const canvas = new OffscreenCanvas(2048, 1024);
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'rgb(0, 0, 255)';
      context.fillRect(0, 0, 2048, 1024);
      context.fillStyle = 'rgb(255, 0, 0)';
      context.fillRect(1920, 896, 128, 128);
      const mapping: SpriteAtlas['mapping'] = {};
      for (let index = 0; index < 128; index++) {
        const [x, y] = [(index % 16) * 128, Math.floor(index / 16) * 128];
        mapping[`image-${index}`] = {x, y, width: 128, height: 128, mask: false, pixelRatio: 1};
      }
      const sprite: SpriteAtlas = {id: 'default', image: await createImageBitmap(canvas), mapping};
      // Every image is used by a feature off screen; the last, red, one fills the canvas.
      const features = [
        ...Array.from({length: 127}, (_, index) => ({
          ...box(100, 10, 101, 11),
          properties: {pattern: `image-${index}`}
        })),
        {...box(-170, -80, 170, 80), properties: {pattern: 'image-127'}}
      ];
      const image = await render(
        fillTile({'fill-pattern': ['get', 'pattern']}, features, {zoom: 5, spriteAtlases: [sprite]}),
        {zoom: 5}
      );
      expectPatternColor(pixel(image, CENTER, CENTER), RED);
      expectPatternColor(pixel(image, 10, 100), RED);
    });

    test('a missing image draws its outline but no fill, beside an image that is drawn', async () => {
      const sprite = await createQuadrantSprite(8);
      // The east half has no image; a polygon far away has one.
      const features = [
        {...box(0, -80, 170, 80), properties: {pattern: 'missing'}},
        {...box(100, 10, 101, 11), properties: {pattern: 'quadrants'}}
      ];
      const image = await render(
        fillTile(
          {
            'fill-pattern': ['get', 'pattern'],
            'fill-outline-color': '#000000',
            'fill-color': '#ff0000'
          },
          features,
          {zoom: 5, spriteAtlases: [sprite]}
        ),
        {zoom: 5}
      );
      // The west edge of the east half is outlined at the canvas center; inside, nothing is drawn.
      const edge = [CENTER - 1, CENTER, CENTER + 1].flatMap(x => pixel(image, x, CENTER - 20));
      expect(Math.min(...edge)).toBeLessThan(160);
      expectPatternColor(pixel(image, CENTER + 20, CENTER), WHITE, 0);
    });

    test('divides the image size by its pixel ratio', async () => {
      const sprite = await createQuadrantSprite(8, 2);
      const image = await render(
        fillTile({'fill-pattern': 'quadrants'}, WORLD, {
          zoom: 5,
          spriteAtlases: [sprite]
        }),
        {zoom: 5}
      );
      expectQuadrants(image, 8);
      expectQuadrantEdges(image, 8);
    });

    test('scales with the map from the integer zoom, as MapLibre GL JS does', async () => {
      const sprite = await createQuadrantSprite(8);
      // At zoom 6.5 the pattern sized at zoom 6 has grown by 2 ** 0.5, to 22.6 pixels.
      const image = await render(
        fillTile({'fill-pattern': 'quadrants'}, WORLD, {
          zoom: 6.5,
          spriteAtlases: [sprite]
        }),
        {zoom: 6.5}
      );
      const period = 16 * 2 ** 0.5;
      expectPatternColor(pixel(image, CENTER + 3, CENTER + 3), RED);
      expectPatternColor(pixel(image, CENTER + Math.floor(period / 2) + 3, CENTER + 3), BLUE);
      expectPatternColor(pixel(image, CENTER + Math.floor(period) + 3, CENTER + 3), RED);
      expectPatternColor(pixel(image, CENTER + 3, CENTER + Math.floor(period / 2) + 3), GREEN);
      expectPatternColor(pixel(image, CENTER + Math.floor(period / 2) + 3, CENTER + 14), BLACK);
    });

    // luma.gl uploads an image to a texture of a software WebGPU adapter (headless Chromium's
    // SwiftShader) through a 2D canvas, which keeps no color for transparent pixels. A GPU adapter
    // copies the image as is.
    test.skipIf(deviceType === 'webgpu')(
      'a light pattern on transparent pixels draws no dark edges where it is scaled',
      async () => {
        // White columns 3 atlas pixels wide on transparent ones, at zoom 6.5, where the pattern sized at
        // zoom 6 is filtered at 2 ** 0.5 times its size. On a white background every pixel stays white,
        // as with MapLibre's premultiplied atlas; transparent black would darken the columns' edges.
        const canvas = new OffscreenCanvas(8, 8);
        const context = canvas.getContext('2d')!;
        context.fillStyle = 'rgb(255, 255, 255)';
        context.fillRect(0, 0, 3, 8);
        const sprite: SpriteAtlas = {
          id: 'default',
          image: await createImageBitmap(canvas),
          mapping: {stripes: {x: 0, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}}
        };
        const image = await render(
          fillTile({'fill-pattern': 'stripes'}, WORLD, {zoom: 6.5, spriteAtlases: [sprite]}),
          {zoom: 6.5}
        );
        let darkest = 255;
        for (let y = 8; y < SIZE - 8; y++) {
          for (let x = 8; x < SIZE - 8; x++) {
            darkest = Math.min(darkest, ...pixel(image, x, y));
          }
        }
        expect(darkest).toBeGreaterThanOrEqual(250);
      }
    );

    test('a pattern takes no color from the pattern packed next to it', async () => {
      // A 4x4 image whose first column is transparent and the rest white, and an opaque red one.
      const canvas = new OffscreenCanvas(8, 4);
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'rgb(255, 255, 255)';
      context.fillRect(1, 0, 3, 4);
      context.fillStyle = 'rgb(255, 0, 0)';
      context.fillRect(4, 0, 4, 4);
      const sprite: SpriteAtlas = {
        id: 'default',
        image: await createImageBitmap(canvas),
        mapping: {
          white: {x: 0, y: 0, width: 4, height: 4, mask: false, pixelRatio: 1},
          red: {x: 4, y: 0, width: 4, height: 4, mask: false, pixelRatio: 1}
        }
      };
      const {image, mapping} = getPatternAtlas(sprite, ['white', 'red']) as any;
      const {x, y} = mapping.white;
      // Every transparent pixel of the white image and its border has no red in it.
      for (let row = y - 1; row <= y + 4; row++) {
        for (let column = x - 1; column <= x + 4; column++) {
          const i = (row * image.width + column) * 4;
          if (image.data[i + 3] === 0) {
            expect([...image.data.slice(i, i + 3)], `${column}, ${row}`).not.toEqual([255, 0, 0]);
            expect(image.data[i + 1], `${column}, ${row}`).toBe(image.data[i]);
          }
        }
      }
    });

    test('fill-opacity applies to the pattern', async () => {
      const sprite = await createQuadrantSprite(8);
      const image = await render(
        fillTile({'fill-pattern': 'quadrants', 'fill-opacity': 0.5}, WORLD, {
          zoom: 5,
          spriteAtlases: [sprite]
        }),
        {zoom: 5}
      );
      expectPatternColor(pixel(image, CENTER + 4, CENTER + 4), [255, 128, 128]);
    });

    test('an SDF image draws its shape in fill-color', async () => {
      const paint = {'fill-pattern': 'bar', 'fill-color': ['get', 'color'], 'fill-opacity': 0.5};
      const spriteAtlases = [await createSdfSprite()];
      const views = [
        ['map', new MapView({id: 'fill-sdf-map'})],
        ['globe', new GlobeView({id: 'fill-sdf-globe', resolution: 36})]
      ] as const;
      for (const [mode, view] of views) {
        const features = [
          {...box(-20, 0, 20, 20), properties: {color: 'rgb(255, 0, 0)'}},
          {...box(-20, -20, 20, 0), properties: {color: 'rgb(0, 0, 255)'}}
        ];
        const layers = fillTile(paint, features, {zoom: 5, mode, spriteAtlases});
        const image = await render(layers, {zoom: 5}, view);
        for (const [y, color] of [
          [CENTER - 20, [255, 128, 128]],
          [CENTER + 20, [128, 128, 255]]
        ] as const) {
          for (const repeat of [-2, 0, 1]) {
            const x = CENTER + repeat * 16;
            // The edge of the shape is one pixel wide at most.
            for (const column of [5, 8, 10]) {
              expectPatternColor(pixel(image, x + column, y), color as any);
            }
            for (const column of [2, 14]) {
              expectPatternColor(pixel(image, x + column, y), WHITE);
            }
          }
        }
      }
    });

    test('draws the outline with the image, without fill-outline-color', async () => {
      const spriteAtlases = [await createQuadrantSprite(8)];
      // Each edge is 0.45 px from the centers of the pixels next to it that the fill does not cover:
      // none of their samples, on a multisampled canvas.
      const [west, south, east, north] = [-39.05, -27.05, 36.05, 28.05].map(
        pixels => pixels * DEGREES_PER_PIXEL
      );
      const features = [box(west, south, east, north)];
      // The outline fades with the distance as in MapLibre GL JS.
      const coverage = 1 - (3 * 0.45 ** 2 - 2 * 0.45 ** 3);
      for (const opacity of [1, 0.5]) {
        const paint = {'fill-pattern': 'quadrants', 'fill-opacity': opacity};
        const image = await render(fillTile(paint, features, {zoom: 5, spriteAtlases}), {zoom: 5});
        for (const [x, y, color] of [
          [36, 4, RED],
          [36, 12, GREEN],
          [-40, 4, BLUE],
          [4, -29, RED],
          [12, -29, BLUE],
          [4, 27, GREEN],
          [12, 27, BLACK]
        ] as const) {
          const alpha = opacity * coverage;
          const expected = color.map(channel => 255 + (channel - 255) * alpha);
          expectPatternColor(pixel(image, CENTER + x, CENTER + y), expected);
        }
      }
    });

    test('draws the outline with the image at its place, also next to the ends of an edge', async () => {
      const spriteAtlases = [await createQuadrantSprite(8)];
      // As above, the edges are 0.45 px from the pixels. The image changes its color 2.05 px from each
      // end of the north and of the west edge: a pixel before that is not on the outline of another
      // edge.
      const [west, south, east, north] = [5.95, -18.05, 34.05, 26.05].map(
        pixels => pixels * DEGREES_PER_PIXEL
      );
      const layers = fillTile({'fill-pattern': 'quadrants'}, [box(west, south, east, north)], {
        zoom: 5,
        spriteAtlases
      });
      const image = await render(layers, {zoom: 5});
      const coverage = 1 - (3 * 0.45 ** 2 - 2 * 0.45 ** 3);
      for (const [x, y, color] of [
        [7, -27, RED],
        [8, -27, BLUE],
        [31, -27, BLUE],
        [32, -27, RED],
        [5, -25, RED],
        [5, -24, GREEN],
        [5, 15, GREEN],
        [5, 16, RED]
      ] as const) {
        const expected = color.map(channel => 255 + (channel - 255) * coverage);
        // Software renderers place the outline a little less exactly.
        expectPatternColor(pixel(image, CENTER + x, CENTER + y), expected, 24);
      }
    });

    test('draws what a style edit adds to a living layer', async () => {
      const spriteAtlases = [await createQuadrantSprite(8)];
      const colored = {'fill-color': '#ff00ff'};
      const patterned = {'fill-pattern': 'quadrants'};
      const outlined = {'fill-pattern': 'quadrants', 'fill-outline-color': '#ff00ff'};
      const features = [box(-1, -1, 1, 1)];
      const layersOf = (paint: Record<string, unknown>) =>
        fillTile(paint, features, {zoom: 5, spriteAtlases});
      const fresh = new Map<object, ImageData>();
      for (const paint of [colored, patterned, outlined]) {
        fresh.set(paint, await render(layersOf(paint), {zoom: 5}));
      }
      expect(countDifferentPixels(fresh.get(colored)!, fresh.get(patterned)!)).toBeGreaterThan(1000);
      expect(countDifferentPixels(fresh.get(patterned)!, fresh.get(outlined)!)).toBeGreaterThan(100);
      const edits = [colored, patterned, outlined, patterned, colored, outlined, colored];
      for (const [index, paint] of edits.entries()) {
        const image = await render(layersOf(paint), {zoom: 5}, undefined, {update: index > 0});
        expect(countDifferentPixels(image, fresh.get(paint)!), `after edit ${index}`).toBe(0);
      }
    });

    test('keeps the fade of a filter of the application, also on an SDF image', async () => {
      // A value of 0.5 is in the middle of the filter's soft edge.
      const props = {
        extensions: [new DataFilterExtension({filterSize: 1})],
        getFilterValue: () => 0.5,
        filterRange: [0, 2],
        filterSoftRange: [1, 2]
      };
      const paint = {'fill-pattern': 'bar', 'fill-color': '#000000'};
      const spriteAtlases = [await createSdfSprite()];
      const image = await render(fillTile(paint, WORLD, {zoom: 5, spriteAtlases, props}), {zoom: 5});
      for (const column of [5, 8, 10]) {
        expectPatternColor(pixel(image, CENTER + column, CENTER), [128, 128, 128]);
      }
      expectPatternColor(pixel(image, CENTER + 14, CENTER), WHITE);
    });

    test('the outline is picked with its position', async () => {
      const spriteAtlases = [await createQuadrantSprite(8)];
      const north = 28.05 * DEGREES_PER_PIXEL;
      const layers = fillTile({'fill-pattern': 'quadrants'}, [box(-1, -1, 1, north)], {
        zoom: 5,
        spriteAtlases,
        props: {pickable: true}
      });
      // The outline and the fill two pixels below it.
      const picked: any[] = [];
      const inspect = async (deck: any) => {
        for (const y of [CENTER - 29, CENTER - 27]) {
          picked.push(await deck.pickObjectAsync({x: CENTER + 10, y, unproject3D: true}));
        }
      };
      await render(layers, {zoom: 5}, undefined, {inspect});
      expect(picked.map(info => info?.sourceLayer?.id.replace(/^.*-polygons/, 'polygons'))).toEqual([
        'polygons-stroke-outline',
        'polygons-fill'
      ]);
      const [outline, fill] = picked.map(info => info.coordinate);
      for (const [index, value] of [10, 28].entries()) {
        const distance = Math.abs(outline[index] - (value + 0.5) * DEGREES_PER_PIXEL);
        expect(distance / DEGREES_PER_PIXEL, `pixels on axis ${index}`).toBeLessThan(1);
      }
      // WebGPU adds the depth bias of the layer to both.
      expect(Math.abs(outline[2] - fill[2]) / METERS_PER_PIXEL, 'height').toBeLessThan(0.004);
    });

    // The segments of the second outline are a hundredth of a pixel long. The third outline goes around the
    // camera, and to the last row of pixels before the far plane.
    test.each([
      [24, 10, 60],
      [6000, 10, 60],
      [24, 1500, 85]
    ])('an outline of %s segments with a radius of %s pixels draws over the ground at pitch %s', async (count, radius, pitch) => {
      const ring = Array.from({length: count}, (_, index) => {
        const angle = (index / count) * 2 * Math.PI;
        return [Math.cos(angle), Math.sin(angle)].map(value => value * radius * DEGREES_PER_PIXEL);
      });
      const circle = {
        type: 'Feature',
        properties: {},
        geometry: {type: 'Polygon', coordinates: [[...ring, ring[0]]]}
      };
      const paint = {'fill-color': 'transparent', 'fill-outline-color': '#000000'};
      const outline = () => fillTile(paint, [circle], {zoom: 5});
      const camera = {zoom: 5, pitch, bearing: 30};
      let isSoftware = false;
      const inspect = (deck: any) => {
        isSoftware = deck.device.info.gpuType === 'cpu';
      };
      const alone = await render(outline(), camera, undefined, {inspect});
      const reds = Array.from({length: SIZE ** 2}, (_, index) => alone.data[index * 4]);
      expect(reds.filter(red => red < 128).length, 'pixels of the outline').toBeGreaterThan(20);
      // A software renderer rounds the place of each vertex to a sixteenth of a pixel: there, the ground is
      // an eighth of a pixel lower.
      const height = isSoftware ? -METERS_PER_PIXEL / 8 : 0;
      const ground = new SolidPolygonLayer({
        id: 'ground',
        data: [box(-170, -85, 170, 85).geometry.coordinates[0].map(vertex => [...vertex, height])],
        getPolygon: (d: any) => d,
        getFillColor: [255, 255, 255],
        parameters: {depthWriteEnabled: true, depthCompare: 'less-equal', depthBias: 0}
      });
      const image = await render([ground, ...outline()], camera);
      expect(countDifferentPixels(image, alone)).toBe(0);
    });

    /** The degrees of a distance next to longitude and latitude 0. */
    const toDegrees = (meters: number) => (meters / 40_075_017) * 360;
    /** The position of a point in meters: to the east, to the north, and up. */
    const toPosition = ([x, y, z = 0]: number[]) => [toDegrees(x), toDegrees(y), z];
    /** A polygon whose points are in meters (see `toPosition`). */
    const createPolygon = (ring: number[][]) => ({
      type: 'Feature',
      properties: {},
      geometry: {type: 'Polygon', coordinates: [[...ring, ring[0]].map(toPosition)]}
    });
    const OUTLINE_PAINT = {'fill-color': 'transparent', 'fill-outline-color': '#000000'};

    /**
     * Draws the outline of a polygon (see `createPolygon`) behind a white wall, 20 meters high, to a
     * distance of 1,000 meters. Returns the columns with an outline.
     */
    const getOutlineColumns = async (ring: number[][], wallDistance: number, cameraHeight = 10, near = 0.1) => {
      const [south, north] = [wallDistance, wallDistance + 10];
      const wall = new SolidPolygonLayer({
        id: 'wall',
        data: [[[-100, south], [100, south], [100, north], [-100, north]].map(toPosition)],
        getPolygon: (d: any) => d,
        getFillColor: [255, 255, 255],
        extruded: true,
        getElevation: 20,
        material: false
      });
      const image = await draw([wall, fillTile(OUTLINE_PAINT, [createPolygon(ring)], {zoom: 15})], {
        view: new FirstPersonView({id: 'walk', near, far: 1000}),
        viewState: {longitude: 0, latitude: 0, position: [0, 0, cameraHeight], bearing: 0, pitch: 0}
      });
      const rows = Array.from({length: SIZE}, (_, y) => y);
      return rows.filter(x => rows.some(y => pixel(image, x, y)[0] < 128));
    };

    // The raised lines are in the first row below the horizon. In its pixels, the planes of their polygons
    // are 1,330 meters away, behind the far plane, or 330 meters, in front of the walls.
    test.each([
      [0, 300, 250],
      [2, 900, 500],
      [8, 900, 500],
      [8, 900, 800]
    ])('an outline at a height of %s and a distance of %s meters is behind a wall at %s meters', async (height, distance, wallDistance) => {
      // Only the northern line is in the view.
      const ring = [[-5000, -100], [5000, -100], [5000, distance], [-5000, distance]];
      const actual = await getOutlineColumns(ring.map(corner => [...corner, height]), wallDistance);
      const focalLength = SIZE / 2 / Math.tan((75 / 2) * (Math.PI / 180));
      const wallReach = (100 / wallDistance) * focalLength;
      // How far each column is past the wall. The wall can cover a part of the pixels at its ends.
      const getDistance = (x: number) => Math.abs(x + 0.5 - CENTER) - wallReach;
      const columns = Array.from({length: SIZE}, (_, x) => x).filter(x => Math.abs(getDistance(x)) > 1);
      expect(actual.filter(x => columns.includes(x))).toEqual(columns.filter(x => getDistance(x) > 0));
    });

    test.each([
      // The wall covers the whole view.
      ['with a slope is behind a wall', [[0.6, 100, 10.1], [1.6, 100, 0], [5, 100, 0]], 50, 10],
      // The first line is a third of a pixel long, and the center of its pixel is a fifth of a pixel past it.
      ['away from the camera is behind a wall', [[0.84, 100, 9.4], [2.52, 200, 8.8], [5, 200, 0]], 90, 10],
      // The ground at the centers of the pixels that the southern line draws is 890 meters away.
      ['behind the far plane does not draw', [[-500, 1100], [500, 1100], [500, 1500], [-500, 1500]], 2000, 16],
      // The ground at the centers of the pixels that the northern line draws is 11.1 meters away.
      ['before the near plane does not draw', [[-50, 5], [50, 5], [50, 10.6], [-50, 10.6]], 2000, 1, 10.8]
    ])('an outline %s', async (_name, ring, wallDistance, cameraHeight, near?: number) => {
      expect(await getOutlineColumns(ring, wallDistance, cameraHeight, near)).toEqual([]);
    });

    test('the edge of a tile does not cut an outline at a height that is inside the tile', async () => {
      // The long edges go down from 100 to 200 meters away from the camera, on less than a pixel. The place
      // of their line at the center of a pixel can be behind the tile, or behind the horizon.
      const triangles = [-14, -10, -6, -2, 2, 6, 10, 14].map(x =>
        createPolygon([[x / 2, 100, 0.8], [x, 200, 0.2], [x + 0.5, 200, 0.2]])
      );
      const drawTile = (clipBounds: number[]) =>
        draw(
          [
            fillTile(OUTLINE_PAINT, triangles, {
              zoom: 15,
              props: {extensions: [new ClipExtension()], clipBounds: clipBounds.map(toDegrees)}
            })
          ],
          {
            view: new FirstPersonView({id: 'walk', near: 0.1, far: 1000}),
            viewState: {longitude: 0, latitude: 0, position: [0, 0, 1.4], bearing: 0, pitch: 0}
          }
        );
      const complete = await drawTile([-10_000, -10_000, 10_000, 10_000]);
      const darkPixels = complete.data.filter((value, index) => index % 4 === 0 && value < 128);
      expect(darkPixels.length).toBeGreaterThan(3);
      expect(countDifferentPixels(await drawTile([-20, 0, 20, 250]), complete)).toBe(0);
    });

    test('an outline at the height of a terrain is behind a wall', async () => {
      // In pixels from the center of the view. The camera is 191 pixels to the south, 16.7 pixels high.
      const toPosition = ([x, y, z = 0]: number[]) => [
        x * DEGREES_PER_PIXEL,
        y * DEGREES_PER_PIXEL,
        z * METERS_PER_PIXEL
      ];
      const getRing = ([west, south, east, north]: number[], height = 0) =>
        [[west, south], [east, south], [east, north], [west, north], [west, south]].map(corner =>
          toPosition([...corner, height])
        );
      const getTerrain = () =>
        new SolidPolygonLayer({
          id: 'terrain',
          operation: 'terrain',
          data: [getRing([-320, -320, 320, 320], 15.2)],
          getPolygon: (d: any) => d
        });
      const getWall = () =>
        new SolidPolygonLayer({
          id: 'wall',
          data: [getRing([-300, 59, 300, 60])],
          getPolygon: (d: any) => d,
          getFillColor: [255, 0, 0],
          extruded: true,
          getElevation: 40 * METERS_PER_PIXEL,
          material: false
        });
      const getOutline = () => {
        const polygon = {
          type: 'Feature',
          properties: {},
          geometry: {type: 'Polygon', coordinates: [getRing([-250, 109, 250, 300])]}
        };
        const paint = {'fill-color': 'transparent', 'fill-outline-color': '#000000'};
        const props = {extensions: [new TerrainExtension()], terrainDrawMode: 'offset'};
        return fillTile(paint, [polygon], {zoom: 5, props});
      };
      const drawLevel = (layers: any[]) =>
        draw(layers, {
          view: new MapView({id: 'level'}),
          viewState: {longitude: 0, latitude: 0, zoom: 5, pitch: 85}
        });
      // At the center of this row, the plane of the terrain is 200 pixels from the camera, before the wall.
      const outline = await drawLevel([getTerrain(), getOutline()]);
      expect(pixel(outline, CENTER, 48)[0]).toBeLessThan(128);
      const wall = await drawLevel([getWall()]);
      const image = await drawLevel([getTerrain(), getWall(), getOutline()]);
      expect(countDifferentPixels(image, wall)).toBe(0);
    });

    // With more uniform blocks than a shader stage of WebGPU permits, the complete frame stays empty.
    test('draws the image with a terrain and the shadows of a light', async () => {
      const terrain = new SolidPolygonLayer({
        id: 'terrain',
        operation: 'terrain',
        data: [box(-2, -2, 2, 2).geometry.coordinates],
        getPolygon: (d: any) => d,
        // Without shadows of the terrain and an outline, a software GPU has fewer shaders to compile.
        shadowEnabled: false
      });
      const paint = {'fill-pattern': 'quadrants', 'fill-antialias': false, 'fill-translate': [8, 0]};
      const fill = fillTile(paint, WORLD, {
        zoom: 5,
        spriteAtlases: [await createQuadrantSprite(8)],
        // The layer of the tiles cuts each tile with a `ClipExtension`.
        props: {
          extensions: [new TerrainExtension(), new ClipExtension()],
          terrainDrawMode: 'offset',
          clipBounds: [-2, -2, 2, 2]
        }
      });
      const shadows = new LightingEffect({
        light: new DirectionalLight({direction: [0, 0, -1], castShadows: true})
      });
      // On WebGPU, the first frame of two passes of deck.gl does not bind all textures, and the device
      // reports an error. The pass of the shadows has no texture of the terrain: only their plugin is
      // necessary here. The pass of the heights has no shadow maps, before the terrain draws one time.
      shadows.preRender = () => {};
      const view = {
        view: new MapView({id: 'shadows'}),
        viewState: {longitude: 0, latitude: 0, zoom: 5},
        effects: [shadows]
      };
      // The first layer with a `TerrainExtension` adds the plugin of the terrain, and all shaders change.
      const draped = new SolidPolygonLayer({
        id: 'draped',
        data: [],
        extensions: [new TerrainExtension()],
        terrainDrawMode: 'drape'
      } as any);
      await draw([terrain, draped], view);
      const image = await draw([terrain.clone({}), fill], {...view, update: true});
      expectPatternColor(pixel(image, CENTER + 4, CENTER + 4), BLUE);
      expectPatternColor(pixel(image, CENTER + 12, CENTER + 4), RED);
      expectPatternColor(pixel(image, CENTER + 4, CENTER + 12), BLACK);
    });

    // In a view that is almost level, each row of pixels shows much more of the ground than the next one.
    test.each([
      // Two pixels below the horizon, the mask starts at the center of the view.
      ['across the view', [[24, 49.5], [104, 49.5]], [64, 104]],
      ['away from the camera', [[64.5, 49.5], [64.5, 110.5]], [80, 110]]
    ])('a mask cuts an outline %s at the right place in a view that is almost level', async (_name, line, [first, last]) => {
      const viewState = {longitude: 0, latitude: 0, zoom: 5, pitch: 85};
      const viewport = new WebMercatorViewport({width: SIZE, height: SIZE, ...viewState});
      const isAcross = line[0][1] === line[1][1];
      const [cutLongitude, cutLatitude] = viewport.unproject(isAcross ? [first, 49.5] : [64.5, first]);
      const maskBox = isAcross ? box(cutLongitude, -30, 30, 30) : box(-30, -30, 30, cutLatitude);
      const mask = new SolidPolygonLayer({
        id: 'mask',
        operation: 'mask',
        data: [maskBox.geometry.coordinates[0]],
        getPolygon: (d: any) => d
      });
      const ring = [...line, [200, 127], line[0]].map(pixels => viewport.unproject(pixels));
      const triangle = {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [ring]}};
      const paint = {'fill-color': 'transparent', 'fill-outline-color': '#000000'};
      const props = {extensions: [new MaskExtension()], maskId: 'mask'};
      const outline = fillTile(paint, [triangle], {zoom: 5, props});
      const image = await draw([mask, outline], {view: new MapView({id: 'level'}), viewState});
      const drawn = Array.from({length: SIZE}, (_, index) => index).filter(index => {
        const [x, y] = isAcross ? [index, 49] : [64, index];
        return pixel(image, x, y)[0] < 128;
      });
      expect(Math.abs(drawn[0] - first), `${drawn}`).toBeLessThanOrEqual(1);
      expect(Math.abs(drawn[drawn.length - 1] - last), `${drawn}`).toBeLessThanOrEqual(1);
      expect(drawn.length).toBeGreaterThan(28);
    });

    // deck.gl reads the depth buffer on WebGPU only.
    test.runIf(deviceType === 'webgpu')('the outline has the depth of the fill in a pitched view', async () => {
      const spriteAtlases = [await createQuadrantSprite(8)];
      const [west, north] = [0.05 * DEGREES_PER_PIXEL, 40 * DEGREES_PER_PIXEL];
      const layers = fillTile({'fill-pattern': 'quadrants'}, [box(west, 0, 1, north)], {
        zoom: 5,
        spriteAtlases,
        props: {pickable: true}
      });
      const differences: number[][] = [];
      const inspect = async (deck: any) => {
        // The west edge goes away from the camera.
        for (let y = CENTER - 16; y < CENTER - 1; y += 2) {
          const [outline, fill] = [
            await deck.pickObjectAsync({x: CENTER, y, unproject3D: true}),
            await deck.pickObjectAsync({x: CENTER + 2, y, unproject3D: true})
          ];
          expect(outline.sourceLayer.id).toMatch(/polygons-stroke-outline$/);
          expect(fill.sourceLayer.id).toMatch(/polygons-fill$/);
          const [, latitude, height] = outline.coordinate.map(
            (value: number, axis: number) => value - fill.coordinate[axis]
          );
          differences.push([latitude / DEGREES_PER_PIXEL, height / METERS_PER_PIXEL]);
        }
      };
      await render(layers, {zoom: 5, pitch: 60}, undefined, {inspect});
      expect(differences).toHaveLength(8);
      expect(Math.max(...differences.flat().map(Math.abs)), 'pixels').toBeLessThan(0.1);
    });

    test('draws the outline of an SDF image where its shape is', async () => {
      const spriteAtlases = [await createSdfSprite()];
      // The west edge is 1.05 px before the shape of the image, or 1.95 px in it.
      for (const [edge, coverage] of [
        [34.95, 0],
        [37.95, 1 - (3 * 0.45 ** 2 - 2 * 0.45 ** 3)]
      ]) {
        const [west, south, east, north] = [edge, -20, 60, 20].map(
          pixels => pixels * DEGREES_PER_PIXEL
        );
        const features = [box(west, south, east, north)];
        const paint = {'fill-pattern': 'bar', 'fill-color': '#000000'};
        const image = await render(fillTile(paint, features, {zoom: 5, spriteAtlases}), {zoom: 5});
        const expected = 255 * (1 - coverage);
        for (const y of [-11, 0, 9]) {
          const actual = pixel(image, CENTER + Math.floor(edge), CENTER + y);
          expectPatternColor(actual, [expected, expected, expected]);
        }
      }
    });

    test('an image missing from the sprite draws nothing', async () => {
      const sprite = await createQuadrantSprite(8);
      // A fill that draws nothing, and has no outline, has no sublayer to render.
      const layers = fillTile({'fill-pattern': 'missing', 'fill-color': '#ff0000'}, WORLD, {
        zoom: 5,
        spriteAtlases: [sprite]
      });
      expect([layers].flat(Infinity).filter(Boolean)).toEqual([]);
    });

    test('keeps its size and shape on a globe', async () => {
      const sprite = await createQuadrantSprite(8);
      const image = await render(
        fillTile({'fill-pattern': 'quadrants'}, [box(-20, -20, 20, 20)], {
          zoom: 5,
          mode: 'globe',
          spriteAtlases: [sprite]
        }),
        {zoom: 5},
        new GlobeView({resolution: 36, id: 'fill-globe-test'})
      );
      expectQuadrants(image, 16);
    });
  });

  describe(`${deviceType}: fill-translate`, () => {
    /** The first x from the left, on the center row, that is not white. */
    function leftEdge(image: ImageData) {
      for (let x = 0; x < SIZE; x++) {
        if (pixel(image, x, CENTER).some(channel => channel < 128)) {
          return x;
        }
      }
      return -1;
    }

    /** The first y from the top, on the center column, that is not white. */
    function topEdge(image: ImageData) {
      for (let y = 0; y < SIZE; y++) {
        if (pixel(image, CENTER, y).some(channel => channel < 128)) {
          return y;
        }
      }
      return -1;
    }

    // The east half of the world: its west edge is at the canvas center.
    const EAST = [box(0, -80, 170, 80)];

    test('offsets a fill by fill-translate pixels', async () => {
      const plain = leftEdge(
        await render(fillTile({'fill-color': '#000000'}, EAST, {zoom: 5}), {zoom: 5})
      );
      // WebGPU's rasterizer can place the edge on either pixel next to the canvas center.
      expect(Math.abs(plain - CENTER)).toBeLessThanOrEqual(1);
      const translated = await render(
        fillTile({'fill-color': '#000000', 'fill-translate': [10, 0]}, EAST, {
          zoom: 5
        }),
        {zoom: 5}
      );
      expect(leftEdge(translated)).toBe(plain + 10);
    });

    test('moves the outline with the fill', async () => {
      const image = await render(
        fillTile(
          {
            'fill-color': '#ffffff',
            'fill-outline-color': '#000000',
            'fill-translate': [10, 0]
          },
          EAST,
          {zoom: 5}
        ),
        {zoom: 5}
      );
      // The west edge is between two pixels. As in MapLibre, the outline draws on the left one, with half
      // of its opacity.
      const columns = Array.from({length: SIZE}, (_, x) => x);
      expect(columns.filter(x => pixel(image, x, CENTER)[0] < 200)).toEqual([CENTER + 9]);
    });

    test('a map anchor turns with the map, a viewport anchor stays on screen', async () => {
      // With the map turned 90 degrees, east points up and south to the right on screen: the
      // south half of the world lies right of the canvas center.
      const SOUTH = [box(-170, -80, 170, 0)];
      const viewState = {zoom: 5, bearing: 90};
      const plain = leftEdge(
        await render(fillTile({'fill-color': '#000000'}, SOUTH, {zoom: 5}), viewState)
      );
      expect(Math.abs(plain - CENTER)).toBeLessThanOrEqual(1);
      // A map-anchored offset of 10 px south moves the fill 10 px to the right on screen.
      const map = await render(
        fillTile({'fill-color': '#000000', 'fill-translate': [0, 10]}, SOUTH, {
          zoom: 5
        }),
        viewState
      );
      expect(leftEdge(map)).toBe(plain + 10);
      // A viewport-anchored offset of 10 px down moves it along its edge, which stays put.
      const viewport = await render(
        fillTile(
          {
            'fill-color': '#000000',
            'fill-translate': [0, 10],
            'fill-translate-anchor': 'viewport'
          },
          SOUTH,
          {zoom: 5}
        ),
        viewState
      );
      expect(leftEdge(viewport)).toBe(plain);
    });

    test('offsets a fill on a globe', async () => {
      const view = new GlobeView({resolution: 36, id: 'translate-globe-test'});
      const SOUTH = [box(-20, -20, 20, 0)];
      const plain = await render(
        fillTile({'fill-color': '#000000'}, SOUTH, {zoom: 5, mode: 'globe'}),
        {zoom: 5},
        view
      );
      const plainTop = topEdge(plain);
      expect(Math.abs(plainTop - CENTER)).toBeLessThanOrEqual(1);
      const translated = await render(
        fillTile({'fill-color': '#000000', 'fill-translate': [0, 10]}, SOUTH, {
          zoom: 5,
          mode: 'globe'
        }),
        {zoom: 5},
        view
      );
      expect(Math.abs(topEdge(translated) - (plainTop + 10))).toBeLessThanOrEqual(1);
    });

    test.each([
      ['map', 'the style'],
      ['globe', 'the style'],
      ['map', 'the data'],
      ['globe', 'the data']
    ] as const)('follows the zoom on a %s, with the colors of %s', async (mode, source) => {
      const zoom = 4;
      const byZoom = (from: unknown, to: unknown) =>
        ['interpolate', ['linear'], ['zoom'], zoom, from, zoom + 1, to];
      const colors = {green: 'rgb(0, 255, 0)', red: 'rgb(255, 0, 0)'};
      const getColor = (name: keyof typeof colors) =>
        source === 'the data' ? ['to-color', ['get', name]] : colors[name];
      const view = mode === 'globe' ? new GlobeView({resolution: 36}) : new MapView();
      /** Draws a square between two steps of the style zoom. */
      const renderFill = (paint: Record<string, unknown>) =>
        render(
          new BasemapLayer({
            id: 'basemap',
            mode,
            style: {
              version: 8,
              sources: {
                area: {type: 'geojson', data: {...box(-1.5, -1.5, 1.5, 1.5), properties: colors}}
              },
              layers: [
                {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
                {id: 'fill', type: 'fill', source: 'area', paint}
              ]
            } as any
          }),
          {zoom: zoom + 0.2},
          view
        );
      const expected = await renderFill({
        'fill-color': 'rgb(0, 204, 0)',
        'fill-opacity': 0.4,
        'fill-outline-color': 'rgb(204, 0, 0)',
        'fill-translate': [10, -5]
      });
      const image = await renderFill({
        'fill-color': byZoom(getColor('green'), 'rgb(0, 0, 0)'),
        'fill-opacity': byZoom(0.25, 1),
        'fill-outline-color': byZoom(getColor('red'), 'rgb(0, 0, 0)'),
        'fill-translate': byZoom(['literal', [0, 0]], ['literal', [50, -25]])
      });
      const count = (test: (value: number, index: number) => boolean) => image.data.filter(test).length;
      expect(count(value => value !== 255)).toBeGreaterThan(1000);
      expect(count((value, index) => Math.abs(value - expected.data[index]) > 3)).toBe(0);
    });

    test('moves the pattern with the fill on a map', async () => {
      const sprite = await createQuadrantSprite(8);
      // Half a pattern right: the blue cell is where the red one was.
      const image = await render(
        fillTile({'fill-pattern': 'quadrants', 'fill-translate': [8, 0]}, WORLD, {
          zoom: 5,
          spriteAtlases: [sprite]
        }),
        {zoom: 5}
      );
      expectPatternColor(pixel(image, CENTER + 4, CENTER + 4), BLUE);
      expectPatternColor(pixel(image, CENTER + 12, CENTER + 4), RED);
      expectPatternColor(pixel(image, CENTER + 4, CENTER + 12), BLACK);
    });
  });

  describe(`${deviceType}: outline of a fill`, () => {
    /** Draws outlines, given in pixels from the lower left corner of the canvas. */
    const drawOutlines = (paths: number[][][]) =>
      draw([
        new FillOutlineLayer({
          id: 'outline',
          data: paths,
          // The y axis of the orthographic view points down from the center.
          getPath: (path: number[][]) => path.map(([x, y]) => [x - CENTER, CENTER - y]) as any,
          getColor: [0, 0, 0],
          widthUnits: 'pixels'
        })
      ]);

    test('draws the pixels of an aliased line, faded with their distance from it', async () => {
      const segments = createSegments();
      const image = await drawOutlines(segments);
      const expected = getAliasedLineOpacities(segments);
      // The canvas is white and the outline black. All other pixels stay white.
      const wrong = expected.flatMap((opacity, index) => {
        const x = index % SIZE;
        const y = Math.floor(index / SIZE);
        const [value] = pixel(image, x, SIZE - 1 - y);
        return Math.abs(value - 255 * (1 - opacity)) > 2
          ? [`${x}, ${y}: ${value}, expected ${Math.round(255 * (1 - opacity))}`]
          : [];
      });
      expect(expected.filter(opacity => opacity > 0).length).toBeGreaterThan(500);
      expect(wrong).toEqual([]);
    });

    test('draws a line without a hole at a very short segment', async () => {
      // Between two steps of the grid of 1/256 pixel, at the edge of the diamond of pixel 10.
      const x = 11 + 0.5 / 256;
      const image = await drawOutlines([
        [[9.5, 10.5], [x - 0.00003, 10.5], [x + 0.00003, 10.5], [13.5, 10.5]]
      ]);
      const values = [8, 9, 10, 11, 12, 13].map(column => pixel(image, column, SIZE - 11)[0]);
      expect(values).toEqual([255, 0, 0, 0, 0, 255]);
    });
  });
}
