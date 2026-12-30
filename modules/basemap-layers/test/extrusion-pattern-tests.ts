// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  getFillExtrusionLightDirection
} from '../src/fill-extrusion-lighting-extension';
import {groupExtrusions} from '../src/extrusion-depth-extension';
import {getBasemapLayers} from '../src/index';
import type {SpriteAtlas} from '../src/sprite';
import {type BackendPaintTestOptions, createBackendRenderer, pixel, SIZE} from './backend-paint-tests';
import {box, createQuadrantSprite} from './fill-style-tests';

/**
 * The tests of `fill-extrusion-pattern`, for one GPU backend. The browser suite of this module
 * runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

const ZOOM = 17;
const HEIGHT = 30;
/** A building about 22 m square, at the origin. */
const BUILDING = box(-0.0001, -0.0001, 0.0001, 0.0001);
const VIEW_STATE = {longitude: 0, latitude: 0.00012, zoom: ZOOM, pitch: 50, bearing: 0};

/** The sublayers that a fill-extrusion style layer draws for one tile of `features`. */
function extrusionTile(
  paint: Record<string, unknown>,
  spriteAtlases: SpriteAtlas[],
  features: unknown[] = [BUILDING]
): any[] {
  const layers = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: ZOOM,
    spriteAtlases,
    styleDefinition: {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers: [
        {
          id: 'building',
          type: 'fill-extrusion',
          source: 'tiles',
          paint: {'fill-extrusion-height': HEIGHT, ...paint}
        }
      ]
    } as any
  });
  const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
  const sublayers = [
    vectorLayer.props.renderSubLayers({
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
      id: 'test-tiles-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: ZOOM}}
    })
  ].flat();
  // As the tile layer does for the sublayers of all its tiles.
  groupExtrusions(sublayers);
  return sublayers;
}

/** A sprite with `solid`, an 8 x 8 image of one color. */
async function createSolidSprite(color: number[]): Promise<SpriteAtlas> {
  const canvas = new OffscreenCanvas(8, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${color.join(', ')})`;
  context.fillRect(0, 0, 8, 8);
  return {
    id: 'default',
    image: await createImageBitmap(canvas),
    mapping: {solid: {x: 0, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}}
  };
}

/** A sprite with `solid`, an 8 x 8 image of one color, and `clear`, a transparent one. */
async function createSolidAndClearSprite(color: number[]): Promise<SpriteAtlas> {
  const canvas = new OffscreenCanvas(16, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${color.join(', ')})`;
  context.fillRect(0, 0, 8, 8);
  return {
    id: 'default',
    image: await createImageBitmap(canvas),
    mapping: {
      solid: {x: 0, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1},
      clear: {x: 8, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}
    }
  };
}

/** The indices of the pixels that are not white. */
function getDrawnPixels(image: ImageData): Set<number> {
  const drawn = new Set<number>();
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i] + image.data[i + 1] + image.data[i + 2] < 750) {
      drawn.add(i / 4);
    }
  }
  return drawn;
}

/** The light vector of the style spec's default light, at bearing 0. */
const LIGHT = getFillExtrusionLightDirection(DEFAULT_FILL_EXTRUSION_LIGHT, 0);

/**
 * MapLibre GL JS's `fill-extrusion-pattern` color (`fill_extrusion_pattern.vertex.glsl`) for an
 * image color, a face normal and no vertical gradient: the light of a surface whose brightness
 * counts as 0.5, without the ambient term, times the image.
 */
function referencePatternShade(color: number[], normal: number[]): number[] {
  const {intensity, color: lightColor} = DEFAULT_FILL_EXTRUSION_LIGHT;
  const angle = Math.min(Math.max(normal.reduce((sum, n, i) => sum + n * LIGHT[i], 0), 0), 1);
  const directional = 1 - intensity + (Math.max(0.5 + intensity, 1) - (1 - intensity)) * angle;
  return color.map((value, i) => {
    const light = Math.min(Math.max(directional * lightColor[i], 0.3 * (1 - lightColor[i])), 1);
    return value * light;
  });
}

const ROOF = [0, 0, 1];
const SOUTH_WALL = [0, -1, 0];
const WALLS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], SOUTH_WALL];

function isNear(a: number[], b: number[], tolerance: number): boolean {
  return a.every((value, i) => Math.abs(value - b[i]) <= tolerance);
}

/** The colors that cover at least `share` of the pixels that are not white. */
function getFaceColors(image: ImageData, share = 0.05): number[][] {
  const counts = new Map<number, number>();
  let total = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const [r, g, b] = [image.data[i], image.data[i + 1], image.data[i + 2]];
    if (r + g + b < 750) {
      const key = (r << 16) | (g << 8) | b;
      counts.set(key, (counts.get(key) || 0) + 1);
      total++;
    }
  }
  return [...counts]
    .filter(([, count]) => count >= share * total)
    .map(([key]) => [key >> 16, (key >> 8) & 255, key & 255]);
}

/** Registers the `fill-extrusion-pattern` tests for one GPU backend. */
export function defineExtrusionPatternTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const draw = createBackendRenderer(options);
  const render = (layers: unknown[]) =>
    draw(layers, {view: new MapView({id: 'extrusion-pattern-test'}), viewState: VIEW_STATE});

  describe(`${deviceType}: fill-extrusion-pattern`, () => {
    test('multiplies the image by the light of each face, as MapLibre does', async () => {
      const COLOR = [200, 160, 120];
      const image = await render(
        extrusionTile(
          {'fill-extrusion-pattern': 'solid', 'fill-extrusion-vertical-gradient': false},
          [await createSolidSprite(COLOR)]
        )
      );
      const expected = [ROOF, ...WALLS].map(normal => referencePatternShade(COLOR, normal));
      const faces = getFaceColors(image);
      const message = JSON.stringify({faces, expected: expected.map(c => c.map(Math.round))});
      // The roof and the south wall face the camera.
      expect(faces.length, message).toBeGreaterThanOrEqual(2);
      for (const face of faces) {
        expect(
          expected.some(color => isNear(face, color, 2)),
          message
        ).toBe(true);
      }
      for (const normal of [ROOF, SOUTH_WALL]) {
        expect(
          faces.some(face => isNear(face, referencePatternShade(COLOR, normal), 2)),
          message
        ).toBe(true);
      }
    });

    test('colors only the closest surface, as MapLibre does', async () => {
      // A building whose image is transparent stands in front of a taller one, whose image is
      // solid. MapLibre GL JS draws the depth of all extrusions first, then colors only the
      // closest surface: the transparent building shows the ground, not the building behind, in
      // whichever order the buildings are drawn.
      const sprite = await createSolidAndClearSprite([200, 160, 120]);
      const paint = {
        'fill-extrusion-pattern': ['get', 'pattern'],
        'fill-extrusion-height': ['get', 'height'],
        'fill-extrusion-vertical-gradient': false
      };
      const near = (pattern: string) => ({
        ...BUILDING,
        properties: {pattern, height: HEIGHT}
      });
      const far = {
        ...box(-0.00005, 0.0002, 0.00005, 0.0003),
        properties: {pattern: 'solid', height: 3 * HEIGHT}
      };
      const nearPixels = getDrawnPixels(
        await render(extrusionTile(paint, [sprite], [near('solid')]))
      );
      const farPixels = getDrawnPixels(await render(extrusionTile(paint, [sprite], [far])));
      const hidden = [...farPixels].filter(index => nearPixels.has(index));
      const shown = [...farPixels].filter(index => !nearPixels.has(index));
      // The far building rises above the near one, and the near one hides part of it.
      expect(hidden.length).toBeGreaterThan(200);
      expect(shown.length).toBeGreaterThan(200);
      for (const features of [
        [near('clear'), far],
        [far, near('clear')]
      ]) {
        const drawn = getDrawnPixels(await render(extrusionTile(paint, [sprite], features)));
        const order = features[0] === far ? 'far first' : 'near first';
        // Edge pixels can differ by antialiasing.
        expect(
          hidden.filter(index => drawn.has(index)).length,
          `${order}: far pixels behind the transparent building`
        ).toBeLessThan(0.05 * hidden.length);
        expect(
          shown.filter(index => drawn.has(index)).length,
          `${order}: far pixels above the transparent building`
        ).toBeGreaterThan(0.95 * shown.length);
      }
    });

    test('repeats the image up the walls', async () => {
      const sprite = await createQuadrantSprite(8);
      const image = await render(
        extrusionTile(
          {'fill-extrusion-pattern': 'quadrants', 'fill-extrusion-vertical-gradient': false},
          [sprite]
        )
      );
      // The quadrants: red, blue, green and black.
      const QUADRANTS = [
        [255, 0, 0],
        [0, 0, 255],
        [0, 255, 0],
        [0, 0, 0]
      ];
      const shadedIndex = (color: number[], normal: number[]) =>
        QUADRANTS.findIndex(quadrant =>
          isNear(color, referencePatternShade(quadrant, normal), 12)
        );
      // Up the middle column, from the bottom of the canvas: the south wall comes first, below the
      // roof. A wall is HEIGHT * 2^ZOOM / 65536 = 60 image pixels high, so its column passes 7
      // quadrants or more. With the pattern placed on the ground plane instead, the column would
      // keep one color. Pixels between two quadrants are skipped.
      const x = SIZE / 2;
      const column: number[] = [];
      for (let y = SIZE - 1; y >= 0; y--) {
        const color = pixel(image, x, y);
        if (column.length > 0 && shadedIndex(color, ROOF) >= 0) {
          break;
        }
        const index = shadedIndex(color, SOUTH_WALL);
        if (index >= 0) {
          column.push(index);
        }
      }
      let changes = 0;
      for (let i = 1; i < column.length; i++) {
        changes += column[i] === column[i - 1] ? 0 : 1;
      }
      expect(column.length, JSON.stringify(column)).toBeGreaterThan(15);
      expect(changes, JSON.stringify(column)).toBeGreaterThanOrEqual(5);
    });
  });
}
