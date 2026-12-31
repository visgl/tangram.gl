// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _CustomProjectionView as CustomProjectionView, type View, log} from '@deck.gl/core';
import {Matrix4} from '@math.gl/core/matrix';
import {lngLatToWorld} from '@math.gl/geospatial/web-mercator';
import {describe, expect, test, vi} from 'vitest';
import {
  DEFAULT_FILL_EXTRUSION_LIGHT,
  getFillExtrusionLightDirection
} from '../src/fill-extrusion-lighting-extension';
import {groupExtrusions} from '../src/extrusion-depth-extension';
import {getBasemapLayers} from '../src/index';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';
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
const VIEW_STATE = {
  longitude: 0,
  latitude: 0.00012,
  // For a projected view.
  center: [0, 0.00012, 0],
  zoom: ZOOM,
  pitch: 50,
  bearing: 0
};

/** The features of a tile, and what its layer needs to draw them. */
type TileProps = {data: any[]; [name: string]: unknown};

/**
 * Features with the coordinates of a tile: from 0 to 1, with y to the south. The tile has the `side` and
 * the north-west `corner` in common units.
 */
function getTileFeatures(features: any[], side: number, corner: number[]): any[] {
  const toTilePosition = (lngLat: number[]) => {
    const [x, y] = lngLatToWorld(lngLat as [number, number]);
    return [(x - corner[0]) / side, (corner[1] - y) / side];
  };
  return features.map(feature => ({
    ...feature,
    geometry: {
      type: 'Polygon',
      coordinates: feature.geometry.coordinates.map((ring: number[][]) => ring.map(toTilePosition))
    }
  }));
}

/** On a map, a tile has its own coordinates. The origin of longitude and latitude is in its middle. */
function getMapTileProps(features: any[]): TileProps {
  const side = 512 / 2 ** ZOOM;
  const corner = [256 - side / 2, 256 + side / 2];
  return {
    data: getTileFeatures(features, side, corner),
    modelMatrix: new Matrix4().scale([side, -side, 1]),
    coordinateOrigin: [...corner, 0],
    coordinateSystem: 'cartesian'
  };
}

/** On a globe, a tile has longitudes and latitudes. */
const getLngLatTileProps = (data: any[]): TileProps => ({data, coordinateSystem: 'lnglat'});

/** In a projected view too, and its long walls have more vertices. */
function getProjectedTileProps(features: any[]): TileProps {
  // The corner of this tile is the origin of longitude and latitude.
  const index = {x: 2 ** ZOOM, y: 2 ** ZOOM, z: ZOOM + 1};
  const tileFeatures = getTileFeatures(features, 512 / 2 ** index.z, [256, 256]);
  return getLngLatTileProps(getTileFeaturesInLngLat(tileFeatures, index, 'projected'));
}

/** The sublayers that a fill-extrusion style layer draws for one tile. */
function extrusionTile(
  paint: Record<string, unknown>,
  spriteAtlases: SpriteAtlas[],
  tileProps: TileProps = getMapTileProps([BUILDING])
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
      tile: {index: {x: 0, y: 0, z: ZOOM}},
      ...tileProps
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

const STRIPES = [
  [255, 0, 0],
  [0, 255, 0],
  [0, 0, 255]
];

/** A sprite with `stripes`, an 18 x 8 image: a red, a green and a blue stripe, from left to right. */
async function createStripeSprite(): Promise<SpriteAtlas> {
  const canvas = new OffscreenCanvas(18, 8);
  const context = canvas.getContext('2d')!;
  STRIPES.forEach((color, index) => {
    context.fillStyle = `rgb(${color.join(', ')})`;
    context.fillRect(index * 6, 0, 6, 8);
  });
  return {
    id: 'default',
    image: await createImageBitmap(canvas),
    mapping: {stripes: {x: 0, y: 0, width: 18, height: 8, mask: false, pixelRatio: 1}}
  };
}

/**
 * A sprite that no pattern atlas can hold: `solid` is 4,096 pixels wide, and `outside`, of the same
 * color, is past it. Two numbers of an attribute cannot hold its place (see `packPatternFrame`).
 */
async function createWideSprite(color: number[]): Promise<SpriteAtlas> {
  const canvas = new OffscreenCanvas(4104, 8);
  const context = canvas.getContext('2d')!;
  context.fillStyle = `rgb(${color.join(', ')})`;
  context.fillRect(0, 0, 4104, 8);
  return {
    id: 'default',
    image: await createImageBitmap(canvas),
    mapping: {
      solid: {x: 0, y: 0, width: 4096, height: 8, mask: false, pixelRatio: 1},
      outside: {x: 4096, y: 0, width: 8, height: 8, mask: false, pixelRatio: 1}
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
  const render = (layers: unknown[], view: View = new MapView({id: 'extrusion-pattern-test'})) =>
    draw(layers, {view, viewState: VIEW_STATE});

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
        await render(extrusionTile(paint, [sprite], getMapTileProps([near('solid')])))
      );
      const farPixels = getDrawnPixels(
        await render(extrusionTile(paint, [sprite], getMapTileProps([far])))
      );
      const hidden = [...farPixels].filter(index => nearPixels.has(index));
      const shown = [...farPixels].filter(index => !nearPixels.has(index));
      // The far building rises above the near one, and the near one hides part of it.
      expect(hidden.length).toBeGreaterThan(200);
      expect(shown.length).toBeGreaterThan(200);
      for (const features of [
        [near('clear'), far],
        [far, near('clear')]
      ]) {
        const drawn = getDrawnPixels(
          await render(extrusionTile(paint, [sprite], getMapTileProps(features)))
        );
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

    test('draws the image with the opacity of each building', async () => {
      const sprite = await createSolidSprite([0, 0, 0]);
      const paint = {
        'fill-extrusion-pattern': 'solid',
        'fill-extrusion-opacity': ['get', 'opacity'],
        'fill-extrusion-height': ['get', 'height']
      };
      const near = (opacity: number) => ({...BUILDING, properties: {opacity, height: HEIGHT}});
      const far = {
        ...box(-0.00005, 0.0002, 0.00005, 0.0003),
        properties: {opacity: 1, height: 3 * HEIGHT}
      };
      const draw = (features: any[]) =>
        render(extrusionTile(paint, [sprite], getMapTileProps(features)));
      const nearAlone = await draw([near(1)]);
      const farAlone = await draw([far]);
      expect((await draw([near(0), far])).data).toEqual(farAlone.data);
      const half = await draw([near(0.5), far]);
      const isBlack = (image: ImageData, index: number) => image.data[index * 4] === 0;
      const nearPixels = [...getDrawnPixels(nearAlone)].filter(index => isBlack(nearAlone, index));
      expect(nearPixels.filter(index => isBlack(farAlone, index)).length).toBeGreaterThan(200);
      const wrong = nearPixels.filter(index => Math.abs(half.data[index * 4] - 128) > 4);
      // Edge pixels can differ by antialiasing.
      expect(wrong.length).toBeLessThan(0.02 * nearPixels.length);
    });

    test('does not draw a building whose image the shader cannot read, also not its depth', async () => {
      const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
      const sprite = await createWideSprite([200, 160, 120]);
      const paint = {
        'fill-extrusion-pattern': ['get', 'pattern'],
        'fill-extrusion-vertical-gradient': false
      };
      const near = {...BUILDING, properties: {pattern: 'outside'}};
      const far = {...box(-0.00005, 0.0002, 0.00005, 0.0003), properties: {pattern: 'solid'}};
      const expected = getDrawnPixels(await render(extrusionTile(paint, [sprite], getMapTileProps([far]))));
      expect(expected.size).toBeGreaterThan(400);
      for (const features of [[near, far], [far, near]]) {
        const drawn = getDrawnPixels(await render(extrusionTile(paint, [sprite], getMapTileProps(features))));
        expect([...drawn].filter(index => !expected.has(index))).toEqual([]);
        expect([...expected].filter(index => !drawn.has(index))).toEqual([]);
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('"outside"'));
      warn.mockRestore();
    });

    test.each([
      {title: 'a map', getTileProps: getMapTileProps, view: undefined},
      {title: 'longitudes and latitudes', getTileProps: getLngLatTileProps, view: undefined},
      {
        title: 'a projected view',
        getTileProps: getProjectedTileProps,
        // With this projection, the picture is that of a map.
        view: new CustomProjectionView({id: 'extrusion-pattern-test', crs: 'EPSG:3857'})
      }
    ])('starts the image on a wall where MapLibre does, for a tile of $title', async ({getTileProps, view}) => {
      // The south and the north wall have a length of 36 pixels, the west and the east wall of 31.5. MapLibre
      // measures the west, the north and the east wall before the south wall. So the south wall begins, at
      // its left end, 99 pixels after the start of the first image: 9 pixels from the start of the sixth one.
      const pixelSize = 360 / (512 * 2 ** ZOOM);
      const building = box(-18 * pixelSize, -15.75 * pixelSize, 18 * pixelSize, 15.75 * pixelSize);
      const paint = {
        'fill-extrusion-pattern': 'stripes',
        'fill-extrusion-vertical-gradient': false
      };
      const tile = extrusionTile(paint, [await createStripeSprite()], getTileProps([building]));
      const image = await render(tile, view);
      const shades = STRIPES.map(color => referencePatternShade(color, SOUTH_WALL));
      /** The stripes of the south wall in a row, without the pixels between two of them. */
      const getStripes = (y: number) => {
        const stripes: {color: number; width: number}[] = [];
        for (let x = 0; x < SIZE; x++) {
          const color = shades.findIndex(shade => isNear(pixel(image, x, y), shade, 12));
          const last = stripes.at(-1);
          if (color >= 0 && last?.color === color) {
            last.width++;
          } else if (color >= 0) {
            stripes.push({color, width: 1});
          }
        }
        return stripes;
      };
      const rows = Array.from({length: SIZE}, (_, y) => getStripes(y)).filter(row => row.length > 5);
      expect(rows.length).toBeGreaterThan(20);
      const stripes = rows[Math.floor(rows.length / 2)];
      const message = JSON.stringify(stripes);
      stripes.slice(1).forEach(({color}, index) => {
        expect(color, message).toBe((stripes[index].color + 1) % 3);
      });
      // The second half of the green stripe comes first.
      expect(stripes[0].color, message).toBe(1);
      expect(stripes[0].width, message).toBeLessThan(stripes[1].width);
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
