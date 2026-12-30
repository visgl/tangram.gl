// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {type Deck, MapView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {getBasemapLayers} from '../src/index';
import {
  createBackendRenderer,
  createImage,
  pixel,
  SIZE,
  type BackendPaintTestOptions
} from './backend-paint-tests';

/**
 * The tests of fills and lines at longitude 180, for one GPU backend. The browser suite of this
 * module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 */

/** A view of longitude 180 on the equator. */
type ViewOptions = {
  /** The distance of longitude 180 from the middle of the view, in pixels to the east. */
  x: number;
  zoom: number;
  pitch?: number;
  repeat?: boolean;
  pixelRatio?: number;
  /** The draw parameters that an application gives to the shapes. */
  parameters?: Record<string, unknown>;
  /** Reads the Deck of the frame, with a basemap that is pickable. */
  inspect?: (deck: Deck<any>) => void;
};

/** The features of one style layer, and the layer. */
type Shape = {
  /** The west and east ends of the parts of the shape, in degrees. */
  parts: [number, number][];
  /** The buffer of the tiles, in the units of a GeoJSON source. */
  buffer?: number;
  layer: any;
};

/** The shapes end at longitude 180, as in most data. */
const CUT: [number, number][] = [
  [170, 180],
  [-180, -170]
];
/** The shapes continue over longitude 180. */
const UNCUT: [number, number][] = [[170, 190]];

const RED = [255, 0, 0];
const DARK_RED = [128, 0, 0];
const FILL = {type: 'fill', paint: {'fill-color': '#ff0000'}};
const OPAQUE_FILL = {type: 'fill', paint: {'fill-color': '#ff0000', 'fill-antialias': false}};
const TRANSLUCENT_FILL = {
  type: 'fill',
  paint: {'fill-color': '#ff0000', 'fill-opacity': 0.5, 'fill-antialias': false}
};
const OUTLINED_FILL = {
  type: 'fill',
  paint: {'fill-color': '#ff0000', 'fill-outline-color': '#00ff00'}
};
const EXTRUSION = {
  type: 'fill-extrusion',
  paint: {'fill-extrusion-color': '#ff0000', 'fill-extrusion-height': 2000}
};
/** The color of its roof in the default light. */
const ROOF_RED = [255, 10, 10];
const LINE = {type: 'line', paint: {'line-color': '#ff0000', 'line-width': 6}};
const TRANSLUCENT_LINE = {type: 'line', paint: {...LINE.paint, 'line-opacity': 0.5}};
/** Translucent also at its center. */
const BLURRED_LINE = {type: 'line', paint: {...LINE.paint, 'line-blur': 10}};

/** A sprite with one image, `solid`, of one color. */
function createSprite(color: number[]) {
  return {
    id: 'default',
    image: createImage(Array.from({length: 8}, () => color)) as any,
    mapping: {solid: {x: 0, y: 0, width: 8, height: 1, mask: false, pixelRatio: 1}}
  };
}

/** A feature with one ring, from its corners. */
function createPolygon(corners: number[][]) {
  const geometry = {type: 'Polygon', coordinates: [[...corners, corners[0]]]};
  return {type: 'Feature', properties: {}, geometry};
}

/** Registers the tests of longitude 180 for one GPU backend. */
export function defineAntimeridianTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  /** Draws the shapes from north to south, and returns the pixels in the middle row of each one. */
  async function draw(
    shapes: Shape[],
    {x, zoom, pitch = 0, repeat = true, pixelRatio = 1, parameters, inspect}: ViewOptions
  ): Promise<number[][][]> {
    const degrees = 360 / (512 * 2 ** zoom);
    const height = SIZE / shapes.length;
    const sources: Record<string, any> = {};
    const layers: any[] = [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}}
    ];
    shapes.forEach(({parts, buffer = 128, layer}, index) => {
      const middle = (SIZE / 2 - (index + 0.5) * height) * degrees;
      const half = (height / 2 - 2) * degrees;
      const features = parts.map(([west, east]) => ({
        type: 'Feature',
        properties: {},
        geometry:
          layer.type === 'line'
            ? {
                type: 'LineString',
                coordinates: [
                  [west, middle],
                  [east, middle]
                ]
              }
            : {
                type: 'Polygon',
                coordinates: [
                  [
                    [west, middle - half],
                    [east, middle - half],
                    [east, middle + half],
                    [west, middle + half],
                    [west, middle - half]
                  ]
                ]
              }
      }));
      const id = `shape-${index}`;
      sources[id] = {type: 'geojson', buffer, data: {type: 'FeatureCollection', features}};
      layers.push({id, source: id, ...layer});
    });
    const image = await render(
      [
        new BasemapLayer({
          id: 'basemap',
          mode: 'map',
          pickable: Boolean(inspect),
          getStyleLayerProps: ({type}) => (parameters && type !== 'background' ? {parameters} : null),
          style: {version: 8, sources, layers} as any
        })
      ],
      {
        view: new MapView({id: 'map', repeat}),
        viewState: {longitude: 180 - x * degrees, latitude: 0, zoom, pitch},
        pixelRatio,
        inspect
      }
    );
    return shapes.map((_, index) =>
      Array.from({length: image.width}, (__, column) =>
        pixel(image, column, Math.floor((index + 0.5) * height * pixelRatio)).slice(0, 3)
      )
    );
  }

  /**
   * Draws a box with a wall at `longitude`, seen from that side. Returns pixels of the middle column,
   * from the top of the view to the ground at the wall.
   */
  async function drawWall({
    longitude,
    isWest,
    repeat = true,
    maxzoom
  }: {
    longitude: number;
    isWest: boolean;
    repeat?: boolean;
    maxzoom?: number;
  }): Promise<string[]> {
    const far = longitude + (isWest ? 4 : -4);
    const ring = [
      [longitude, -1],
      [far, -1],
      [far, 1],
      [longitude, 1],
      [longitude, -1]
    ];
    const geometry = {type: 'Polygon', coordinates: [ring]};
    const paint = {'fill-extrusion-color': '#ff0000', 'fill-extrusion-height': 100_000};
    const style = {
      version: 8,
      sources: {
        box: {
          type: 'geojson',
          data: {type: 'Feature', properties: {}, geometry},
          ...(maxzoom !== undefined && {maxzoom})
        }
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {id: 'box', source: 'box', type: 'fill-extrusion', paint}
      ]
    };
    const image = await render(
      [new BasemapLayer({id: 'basemap', mode: 'map', style: style as any})],
      {
        view: new MapView({id: 'map', repeat}),
        viewState: {longitude, latitude: 0, zoom: 5, pitch: 60, bearing: isWest ? 90 : -90}
      }
    );
    return [10, 20, 30, 40, 50, 60].map(y => `${y}: ${pixel(image, SIZE / 2, y)}`);
  }

  /** The columns where a row does not have `color`, with their colors. */
  function getOtherColumns(row: number[][], color: number[]): string[] {
    return row.flatMap((actual, column) =>
      actual.some((value, i) => Math.abs(value - color[i]) > 3) ? [`${column}: ${actual}`] : []
    );
  }

  describe(`${deviceType}: longitude 180`, () => {
    // Longitude 180 is to the west of the center of its pixel, or to the east of it.
    test.each([0.3, 0.6])('draws no line between two copies of the world, %d into a pixel', async x => {
      const kinds: [string, Omit<Shape, 'layer'>][] = [
        ['shapes that end there', {parts: CUT}],
        ['shapes that end there, in tiles without a buffer', {parts: CUT, buffer: 0}],
        ['shapes that continue', {parts: UNCUT}]
      ];
      const layers = [FILL, TRANSLUCENT_FILL, LINE, TRANSLUCENT_LINE, BLURRED_LINE];
      for (const [name, kind] of kinds) {
        const rows = await draw(
          layers.map(layer => ({...kind, layer})),
          {x, zoom: 5}
        );
        const [red] = rows[4][0];
        expect(red, 'the red of the blurred line').toBeGreaterThan(50);
        expect(red).toBeLessThan(205);
        const colors = [RED, DARK_RED, RED, DARK_RED, [red, 0, 0]];
        expect(
          rows.map((row, index) => getOtherColumns(row, colors[index])),
          name
        ).toEqual([[], [], [], [], []]);
      }
    });

    test('draws no line at a zoom below 12 with a pixel ratio of 2', async () => {
      const parts: [number, number][] = [
        [179.9, 180],
        [-180, -179.9]
      ];
      // Longitude 180 is 0.3 device pixels into a pixel.
      const [row] = await draw([{parts, layer: FILL}], {x: 0.15, zoom: 11.9, pixelRatio: 2});
      expect(getOtherColumns(row, RED)).toEqual([]);
    });

    test('draws a translucent fill one time that reaches less than a pixel over longitude 180', async () => {
      const zoom = 5;
      const half = (0.75 * 360) / (512 * 2 ** zoom);
      const parts: [number, number][] = [[180 - half, 180 + half]];
      // The fill covers the pixel of longitude 180.
      const [row] = await draw([{parts, layer: TRANSLUCENT_FILL}], {x: 0.75, zoom});
      expect(getOtherColumns([row[SIZE / 2]], DARK_RED)).toEqual([]);
    });

    test('draws a fill one time with the blend parameters of an application', async () => {
      const paint = {'fill-color': '#800000', 'fill-antialias': false};
      // Adds the color to the color below it.
      const parameters = {depthWriteEnabled: false, blendColorDstFactor: 'one'};
      for (const x of [0.3, 0.6]) {
        const shape = {parts: UNCUT, layer: {type: 'fill', paint}};
        const [row] = await draw([shape], {x, zoom: 5, parameters});
        expect(getOtherColumns(row, DARK_RED), `${x} into a pixel`).toEqual([]);
      }
    });

    test('draws the outline of a fill at longitude 180 in all of its pixels', async () => {
      for (const x of [0.3, 0.6]) {
        const [row] = await draw([{parts: CUT, layer: OUTLINED_FILL}], {x, zoom: 5});
        const [red, green] = row[SIZE / 2];
        expect(green, `${row[SIZE / 2]}`).toBeGreaterThan(220);
        expect(red).toBeLessThan(35);
        expect(getOtherColumns(row, RED)).toEqual([`${SIZE / 2}: ${row[SIZE / 2]}`]);
      }
    });

    test('draws an opaque fill that has other triangles in the other copy', async () => {
      const zoom = 5;
      const degrees = 360 / (512 * 2 ** zoom);
      /**
       * Loads a diamond over longitude 180. Its first corner decides which diagonal divides it. In the
       * tile to the west, both triangles reach over longitude 180. In the other tile, they end there.
       */
      const fetchTile = async (url: string) => {
        const [tileX, tileY] = url.match(/(\d+)\/(\d+)\.mvt/)!.slice(1).map(Number);
        const [west, south, east, north] = [[-60, 60], [0, 10], [60, 60], [0, 110]];
        const corners = tileX === 31 ? [south, east, north, west] : [west, south, east, north];
        const toTile = ([x, y]: number[]) => [(tileX === 31 ? 1 : 0) + x / 512, 1 - y / 512];
        return tileY === 15 ? [createPolygon(corners.map(toTile))] : [];
      };
      const style = {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
          {id: 'fill', source: 'tiles', ...OPAQUE_FILL}
        ]
      } as any;
      for (const x of [0.3, 0.6]) {
        const image = await render(
          [new BasemapLayer({id: 'basemap', mode: 'map', style, fetch: fetchTile as any})],
          {
            view: new MapView({id: 'map', repeat: true}),
            viewState: {longitude: 180 - x * degrees, latitude: 60 * degrees, zoom}
          }
        );
        const column = Array.from({length: 80}, (_, y) => pixel(image, SIZE / 2, y + SIZE / 2 - 40));
        expect(getOtherColumns(column, RED), `${x} into a pixel`).toEqual([]);
      }
    });

    test('draws the copy to the west over the pattern of a background', async () => {
      const paint = {'background-pattern': 'solid', 'background-opacity': 0.5};
      const features = [
        [140, 180],
        [-180, -140]
      ].map(([west, east]) =>
        createPolygon([
          [west, 0],
          [east, 0],
          [east, 40],
          [west, 40]
        ])
      );
      for (const zoom of [0.5, 5]) {
        const layers = getBasemapLayers({
          idPrefix: 'test',
          mode: 'map',
          zoom,
          spriteAtlases: [createSprite([0, 0, 255])],
          styleDefinition: {
            version: 8,
            sources: {shape: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
            layers: [
              {id: 'background', type: 'background', paint},
              {id: 'fill', source: 'shape', ...FILL}
            ]
          } as any
        });
        const frame = await render(layers, {
          view: new MapView({id: 'map', repeat: true}),
          viewState: {longitude: -179.9, latitude: 0, zoom}
        });
        const [fillRow, patternRow] = [0.4, 0.7].map(y =>
          Array.from({length: SIZE}, (_, x) => pixel(frame, x, Math.floor(y * SIZE)).slice(0, 3))
        );
        expect(getOtherColumns(fillRow, RED), `the fill at zoom ${zoom}`).toEqual([]);
        // The pattern draws one time in each place. The canvas is white.
        expect(getOtherColumns(patternRow, [128, 128, 255]), `the pattern at zoom ${zoom}`).toEqual([]);
      }
    });

    test('draws the pattern of a background without a gap at a high zoom', async () => {
      const paint = {'background-pattern': 'solid'};
      // The place of longitude 180, in pixels to the east of the middle of the view.
      for (const [zoom, x] of [
        [12, 7.4],
        [18, -37.3]
      ]) {
        const layers = getBasemapLayers({
          idPrefix: 'test',
          mode: 'map',
          zoom,
          spriteAtlases: [createSprite(RED)],
          styleDefinition: {
            version: 8,
            sources: {},
            layers: [{id: 'background', type: 'background', paint}]
          } as any
        });
        const longitude = (x < 0 ? -180 : 180) - (x * 360) / (512 * 2 ** zoom);
        const image = await render(layers, {
          view: new MapView({id: 'map', repeat: true}),
          viewState: {longitude, latitude: 0, zoom}
        });
        const row = Array.from({length: SIZE}, (_, column) => pixel(image, column, SIZE / 2));
        expect(getOtherColumns(row, RED), `zoom ${zoom}`).toEqual([]);
      }
    });

    test('draws a translucent pattern one time at a high zoom', async () => {
      const zoom = 18;
      const layers = getBasemapLayers({
        idPrefix: 'test',
        mode: 'map',
        zoom,
        spriteAtlases: [createSprite([0, 0, 255])],
        styleDefinition: {
          version: 8,
          sources: {},
          layers: [
            {
              id: 'background',
              type: 'background',
              paint: {'background-pattern': 'solid', 'background-opacity': 0.5}
            }
          ]
        } as any
      });
      const longitude = -180 + (37.3 * 360) / (512 * 2 ** zoom);
      const image = await render(layers, {
        view: new MapView({id: 'map', repeat: true}),
        viewState: {longitude, latitude: 0, zoom}
      });
      const reds = Array.from({length: SIZE}, (_, column) => pixel(image, column, SIZE / 2)[0]);
      // The canvas is white. A second pattern would halve the red again.
      expect(Math.min(...reds)).toBeGreaterThan(120);
      expect(reds[SIZE - 1]).toBeLessThan(135);
    });

    /** Draws a translucent fill in all tiles but `waiting`. Tile `parent` was loaded at an earlier zoom. */
    const drawTranslatedTiles = (
      x: number,
      tiles: {waiting: string; parent: string; loaded: string[]},
      view: {longitude: number; latitude: number},
      [previousZoom, zoom]: [number, number]
    ): Promise<ImageData> => {
      const fetchTile = async (url: string) => {
        if (url.includes(`/${tiles.waiting}.mvt`)) {
          await new Promise(() => {});
        }
        return [
          createPolygon([
            [-0.05, -0.05],
            [1.05, -0.05],
            [1.05, 1.05],
            [-0.05, 1.05]
          ])
        ];
      };
      const style = {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
          {
            id: 'fill',
            source: 'tiles',
            type: 'fill',
            paint: {...TRANSLUCENT_FILL.paint, 'fill-translate': [x, 0]}
          }
        ]
      } as any;
      return render(
        [new BasemapLayer({id: 'basemap', mode: 'map', style, fetch: fetchTile as any})],
        {
          view: new MapView({id: 'map', repeat: true}),
          viewState: {...view, zoom},
          previousViewStates: [{...view, zoom: previousZoom}],
          isLayerReady: (layer: any) => {
            if (!layer.state?.tilesetViews) {
              return true;
            }
            const names = [...layer.state.tilesetViews.values()].flatMap(tileView =>
              tileView.visibleTiles.map(({index: {x, y, z}}: any) => `${z}/${x}/${y}`)
            );
            return [tiles.parent, ...tiles.loaded].every(name => names.includes(name));
          }
        }
      );
    };

    test.each([0, 10])('draws a tile below its loaded children one time, moved by %d pixels', async x => {
      // Tile 4/0/7 does not load, so its parent 3/0/3 draws below tile 4/0/6 also.
      const tiles = {waiting: '4/0/7', parent: '3/0/3', loaded: ['4/0/6', '4/15/6', '4/15/7']};
      // The corner of tiles 4/15/6, 4/15/7, 4/0/6 and 4/0/7.
      const latitude = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI / 8));
      const image = await drawTranslatedTiles(x, tiles, {longitude: 180 - 1e-3, latitude}, [3, 4]);
      for (const y of [SIZE / 4, (3 * SIZE) / 4]) {
        const row = Array.from({length: SIZE}, (_, column) => pixel(image, column, y));
        expect(getOtherColumns(row, DARK_RED), `row ${y}`).toEqual([]);
      }
    });

    test('draws a tile below a loaded child of a much higher zoom level that is near longitude 180', async () => {
      // The view is between tile 11/0/1023, which does not load, and tile 11/1/1023.
      const tiles = {waiting: '11/0/1023', parent: '1/0/0', loaded: ['11/1/1023']};
      const view = {longitude: -180 + 360 / 2 ** 11, latitude: 180 / 2 ** 11};
      const image = await drawTranslatedTiles(10, tiles, view, [1, 11]);
      const row = Array.from({length: SIZE}, (_, column) => pixel(image, column, SIZE / 2));
      expect(getOtherColumns(row, DARK_RED)).toEqual([]);
    });

    test('draws an extrusion in front of the ground of the next copy', async () => {
      /** Draws a tall box to the west of `longitude`, with `longitude` in the middle of the view. */
      const drawBox = (longitude: number) => {
        const corners = [
          [-4, -2],
          [-1, -2],
          [-1, 2],
          [-4, 2]
        ].map(([x, y]) => [longitude + x, y]);
        const paint = {'fill-extrusion-color': '#ff0000', 'fill-extrusion-height': 400_000};
        const style = {
          version: 8,
          sources: {box: {type: 'geojson', data: createPolygon(corners)}},
          layers: [
            {id: 'background', type: 'background', paint: {'background-color': '#0000ff'}},
            {id: 'box', source: 'box', type: 'fill-extrusion', paint}
          ]
        };
        return render(
          [new BasemapLayer({id: 'basemap', mode: 'map', style: style as any})],
          {
            view: new MapView({id: 'map', repeat: true}),
            // From the west: the top of the box is in front of the ground to the east.
            viewState: {longitude, latitude: 0, zoom: 4, pitch: 60, bearing: 90}
          }
        );
      };
      const countRed = (image: ImageData) =>
        Array.from({length: SIZE * SIZE}, (_, i) => image.data[i * 4]).filter(red => red > 100).length;
      const expected = countRed(await drawBox(0));
      expect(expected).toBeGreaterThan(500);
      const actual = countRed(await drawBox(180));
      expect(Math.abs(actual - expected)).toBeLessThan(0.02 * expected);
    });

    test('draws translated fills and lines one time over longitude 180', async () => {
      const paints = [
        {type: 'fill', paint: {...TRANSLUCENT_FILL.paint, 'fill-translate': [0, 0]}},
        {type: 'line', paint: {...TRANSLUCENT_LINE.paint, 'line-translate': [0, 0]}}
      ];
      // The distance from longitude 180 to the ends of the shapes, in degrees.
      for (const [zoom, degrees] of [
        [5, 10],
        [13, 0.05]
      ]) {
        for (const translate of [10, -10]) {
          const layers = paints.map(({type, paint}) => ({
            type,
            paint: {...paint, [`${type}-translate`]: [translate, 0]}
          }));
          const parts: [number, number][] = [
            [180 - degrees, 180],
            [-180, -180 + degrees]
          ];
          const rows = await draw(
            layers.map(layer => ({parts, layer})),
            {x: 0.3, zoom}
          );
          if (zoom === 5) {
            expect(
              rows.map(row => getOtherColumns(row, DARK_RED)),
              `zoom ${zoom}, ${translate} pixels`
            ).toEqual([[], []]);
          } else {
            // From zoom 12, a line of one or two pixels can show where the two copies meet.
            for (const row of rows) {
              row.splice(SIZE / 2 - 1, 2);
              expect(getOtherColumns(row, DARK_RED), `${translate} pixels`).toEqual([]);
            }
          }
        }
      }
    });

    test('draws no line through an extrusion on a pitched map', async () => {
      // The rows show if two copies draw the same roof: their depths have different rounding errors.
      const shapes = Array.from({length: 5}, () => ({parts: UNCUT, layer: EXTRUSION}));
      for (const x of [0.2, 0.4, 0.6]) {
        const rows = await draw(shapes, {x, zoom: 5, pitch: 20});
        expect(
          rows.map(row => getOtherColumns(row, ROOF_RED)),
          `${x} into a pixel`
        ).toEqual(shapes.map(() => []));
      }
    });

    // On WebGPU, a rounding error can give single pixels of this wall to the copy to the west. The
    // background of the next copy covers them.
    test.runIf(deviceType === 'webgl')('draws the west wall of an extrusion at longitude 180', async () => {
      const column = await drawWall({longitude: -180, isWest: true});
      // Longitude -90 is an edge of a tile too, but the world continues there.
      const expected = await drawWall({longitude: -90, isWest: true});
      expect(expected[3], 'in the wall').toMatch(/^40: 2\d\d,/);
      expect(column).toEqual(expected);
    });

    test('draws the east wall of an extrusion in the tile of zoom 0 without copies of the world', async () => {
      const options = {isWest: false, repeat: false, maxzoom: 0};
      const column = await drawWall({longitude: 180, ...options});
      const expected = await drawWall({longitude: 90, ...options});
      expect(expected[3], 'in the wall').toMatch(/^40: 2\d\d,/);
      expect(column).toEqual(expected);
    });

    // Deck has `pickMultipleObjects` only on WebGL.
    test.runIf(deviceType === 'webgl')('picks a fill that continues over longitude 180 one time', async () => {
      let picked: unknown[] = [];
      const inspect = (deck: Deck<any>) => {
        picked = deck.pickMultipleObjects({x: SIZE / 2, y: SIZE / 2});
      };
      await draw([{parts: UNCUT, layer: FILL}], {x: 0.6, zoom: 5, inspect});
      expect(picked).toHaveLength(1);
    });

    test('draws the tile of zoom 0 only between longitude -180 and 180', async () => {
      const zoom = 0.5;
      const parts: [number, number][] = [[150, 180]];
      // The buffer of the tile holds the shape again, at the other side of the world.
      const [row] = await draw([{parts, layer: TRANSLUCENT_FILL}], {x: 0, zoom});
      const west = Math.round(SIZE / 2 - (30 / 360) * 512 * 2 ** zoom);
      expect(getOtherColumns(row.slice(west + 1, SIZE / 2), DARK_RED)).toEqual([]);
      expect(getOtherColumns(row.slice(SIZE / 2), [0, 0, 0])).toEqual([]);

      // Without `repeat`, the map draws nothing past longitude 180. The canvas is white.
      const paint = {...FILL.paint, 'fill-translate': [0, 1], 'fill-antialias': false};
      const [singleRow] = await draw([{parts: [[150, 180.5]], layer: {type: 'fill', paint}}], {
        x: 0.3,
        zoom,
        repeat: false
      });
      expect(getOtherColumns(singleRow.slice(west + 1, SIZE / 2), RED)).toEqual([]);
      const [red, green] = singleRow[SIZE / 2];
      expect(red, 'in the pixel of longitude 180').toBe(green);
      expect(getOtherColumns(singleRow.slice(SIZE / 2 + 1), [255, 255, 255])).toEqual([]);
    });
  });
}
