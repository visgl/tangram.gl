// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {LAYER_BLEND_DRAWS, type LayerBlendMode} from '../src/layer-blend';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  createImage,
  expectColor,
  pixel,
  SIZE
} from './backend-paint-tests';
import {box} from './fill-style-tests';
import {createLine, failOnDeviceErrors} from './layer-opacity-tests';
import {blendAsMapLibre, type PremultipliedColor} from './maplibre-blend';
import {createTerrariumTile} from './terrarium-tile';

/**
 * The tests of `fill-layer-blend`, `line-layer-blend` and `raster-layer-blend` that run on both GPU
 * backends. Each mode draws over an opaque, a translucent and a transparent part of the map.
 */

const [LONGITUDE, LATITUDE] = [5.6, 5.6];
const ZOOM = 5;
/** The pixels of a degree at the zoom. */
const SCALE = (512 * 2 ** ZOOM) / 360;

type Rgb = [number, number, number];
type Column = {x: number; color: Rgb; alpha: number};
type Row = {y: number; color: Rgb; alpha: number};

/** The parts of the map below the layers. */
const COLUMNS: Column[] = [
  {x: -0.9, color: [220, 130, 40], alpha: 1},
  {x: 0, color: [40, 160, 230], alpha: 0.5},
  {x: 0.9, color: [0, 0, 0], alpha: 0}
];
/** The layers with a blend mode. */
const ROWS = {
  fill: {y: 0.9, color: [200, 90, 30], alpha: 0.6},
  line: {y: 0, color: [60, 220, 140], alpha: 1},
  raster: {y: -0.9, color: [90, 150, 250], alpha: 0.5}
} as const satisfies Record<string, Row>;

const at = (west: number, south: number, east: number, north: number) =>
  box(LONGITUDE + west, LATITUDE + south, LONGITUDE + east, LATITUDE + north);
const toCss = (color: readonly number[], alpha = 1) => `rgba(${color.join(', ')}, ${alpha})`;

type BlendStyle = {
  mode: LayerBlendMode;
  isGlobe?: boolean;
  isProjected?: boolean;
  hasTerrain?: boolean;
  /** Draws tiles in the complete view, in the color of the raster row, and no other layer. */
  hasTiles?: boolean;
  /** An opaque color below all layers. */
  background?: Rgb;
};

function createBasemap({mode, isGlobe, hasTerrain, hasTiles, background}: BlendStyle): BasemapLayer {
  const {fill, line, raster} = ROWS;
  const url = createImage([[...raster.color]]).toDataURL();
  const [west, south, east, north] = [-1.3, raster.y - 0.3, 1.3, raster.y + 0.3];
  const corners = [[west, north], [east, north], [east, south], [west, south]];
  const rasterPaint = {
    'raster-opacity': raster.alpha,
    'raster-fade-duration': 0,
    'raster-layer-blend': mode
  };
  return new BasemapLayer({
    id: 'basemap',
    mode: isGlobe ? 'globe' : 'map',
    loadOptions: {
      fetch: (request: string) =>
        request.includes('dem.test') ? createTerrariumTile(20) : fetch(url)
    },
    style: {
      version: 8,
      transition: {duration: 0, delay: 0},
      ...(hasTerrain && {terrain: {source: 'dem'}}),
      sources: {
        ...(hasTerrain && {
          dem: {
            type: 'raster-dem',
            tiles: ['https://dem.test/{z}/{x}/{y}.png'],
            encoding: 'terrarium',
            tileSize: 256,
            maxzoom: 8
          }
        }),
        below: {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: COLUMNS.map(({x, color, alpha}) => ({
              ...at(x - 0.4, -1.3, x + 0.4, 1.3),
              properties: {color: toCss(color, alpha)}
            }))
          }
        },
        fill: {type: 'geojson', data: at(-1.3, fill.y - 0.3, 1.3, fill.y + 0.3)},
        line: {
          type: 'geojson',
          data: createLine([LONGITUDE - 1.3, LATITUDE + line.y], [LONGITUDE + 1.3, LATITUDE + line.y])
        },
        image: {
          type: 'image',
          url,
          coordinates: corners.map(([x, y]) => [LONGITUDE + x, LATITUDE + y])
        },
        tiles: {type: 'raster', tiles: ['https://tiles.test/{z}/{x}/{y}.png'], tileSize: 256}
      },
      layers: [
        ...(background
          ? [{id: 'background', type: 'background', paint: {'background-color': toCss(background)}}]
          : []),
        {id: 'below', type: 'fill', source: 'below', paint: {'fill-color': ['get', 'color']}},
        ...(hasTiles
          ? [{id: 'tiles', type: 'raster', source: 'tiles', paint: rasterPaint}]
          : [
              {
                id: 'fill',
                type: 'fill',
                source: 'fill',
                paint: {
                  'fill-color': toCss(fill.color),
                  'fill-layer-opacity': fill.alpha,
                  'fill-layer-blend': mode
                }
              },
              {
                id: 'line',
                type: 'line',
                source: 'line',
                paint: {'line-color': toCss(line.color), 'line-width': 16, 'line-layer-blend': mode}
              },
              {id: 'image', type: 'raster', source: 'image', paint: rasterPaint}
            ])
      ]
    }
  } as any);
}

const premultiply = (color: readonly number[], alpha: number) =>
  [...color.map(value => (value / 255) * alpha), alpha] as PremultipliedColor;

/** Expects the colors of MapLibre GL JS, on a white page, where each row crosses each column. */
function expectBlended(image: ImageData, {mode, hasTiles, background}: BlendStyle): void {
  const wrong: string[] = [];
  for (const [name, row] of Object.entries(ROWS)) {
    const source = hasTiles ? ROWS.raster : row;
    for (const column of COLUMNS) {
      const page = background ? premultiply(background, 1) : ([0, 0, 0, 0] as PremultipliedColor);
      const target = blendAsMapLibre('normal', premultiply(column.color, column.alpha), page);
      const color = blendAsMapLibre(mode, premultiply(source.color, source.alpha), target);
      const expected = color.slice(0, 3).map(value => (value + 1 - color[3]) * 255);
      const actual = pixel(
        image,
        Math.round(SIZE / 2 + column.x * SCALE),
        Math.round(SIZE / 2 - row.y * SCALE)
      ).slice(0, 3);
      if (expected.some((value, channel) => Math.abs(value - actual[channel]) > 4)) {
        const place = `${name} on alpha ${column.alpha}`;
        wrong.push(`${place}: ${[...actual]}, and not ${expected.map(Math.round)}`);
      }
    }
  }
  expect(wrong).toEqual([]);
}

const MODES = Object.keys(LAYER_BLEND_DRAWS) as LayerBlendMode[];

/** Registers the tests of the blend modes of a layer that run on both GPU backends. */
export function defineLayerBlendTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const viewState = {longitude: LONGITUDE, latitude: LATITUDE, zoom: ZOOM};
  const getView = ({isGlobe, isProjected}: BlendStyle) => {
    if (isProjected) {
      return {
        view: new CustomProjectionView({id: 'blend-projected', crs: 'EPSG:32632'}),
        viewState: {center: [LONGITUDE, LATITUDE, 0], zoom: ZOOM}
      };
    }
    return {
      view: isGlobe
        ? new GlobeView({id: 'blend-globe', resolution: 10})
        : new MapView({id: 'blend-map'}),
      // The scale of a globe is that of a map at its center.
      viewState
    };
  };

  describe(`${deviceType}: the blend mode of a whole layer`, () => {
    failOnDeviceErrors();

    test.each(MODES)('%s: fills, lines and images on a map', async mode => {
      const style: BlendStyle = {mode};
      expectBlended(await render([createBasemap(style)], getView(style)), style);
    });

    const CASES: [string, Omit<BlendStyle, 'mode'>][] = [
      ['raster tiles on a map', {hasTiles: true}],
      ['a projected view', {isProjected: true}],
      ['raster tiles in a projected view', {isProjected: true, hasTiles: true}],
      ['a globe', {isGlobe: true, background: [240, 230, 200]}],
      ['raster tiles on a globe', {isGlobe: true, hasTiles: true, background: [240, 230, 200]}],
      ['a terrain', {hasTerrain: true, background: [240, 230, 200]}],
      ['raster tiles on a terrain', {hasTerrain: true, hasTiles: true, background: [240, 230, 200]}]
    ];
    test.each(CASES)('multiply and hard-light: %s', async (_name, parts) => {
      for (const mode of ['multiply', 'hard-light'] as const) {
        const style: BlendStyle = {mode, ...parts};
        expectBlended(await render([createBasemap(style)], getView(style)), style);
      }
    });

    test('a raster pixel without an alpha does not change the map', async () => {
      const url = createImage([[255, 255, 255]]).toDataURL();
      const draw = (paint: object) => {
        const basemap = new BasemapLayer({
          id: 'basemap',
          loadOptions: {fetch: () => fetch(url)},
          style: {
            version: 8,
            sources: {tiles: {type: 'raster', tiles: ['https://tiles.test/{z}/{x}/{y}.png'], tileSize: 256}},
            layers: [
              {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
              {
                id: 'tiles',
                type: 'raster',
                source: 'tiles',
                paint: {'raster-fade-duration': 0, 'raster-contrast': 0.99, ...paint}
              }
            ]
          }
        } as any);
        return render([basemap], getView({mode: 'screen'}));
      };
      // The contrast makes the color 50 times as large as the alpha, which is 0 in 8 bits.
      const faint = await draw({'raster-opacity': 0.001, 'raster-layer-blend': 'screen'});
      expectColor(pixel(faint, SIZE / 2, SIZE / 2), [0, 0, 0], 1);
      const opaque = await draw({'raster-layer-blend': 'screen'});
      expectColor(pixel(opaque, SIZE / 2, SIZE / 2), [255, 255, 255], 1);
    });

    test('raster tiles in each of two views', async () => {
      const style: BlendStyle = {mode: 'multiply', hasTiles: true};
      // Each view selects its own tiles. The second one has the tiles of another zoom level.
      const views = {left: {...viewState}, right: {...viewState, zoom: ZOOM - 1}};
      const image = await render([createBasemap(style)], {
        view: [
          new MapView({id: 'left', width: SIZE / 2}),
          new MapView({id: 'right', x: SIZE / 2, width: SIZE / 2})
        ],
        viewState: views
      });
      const {raster} = ROWS;
      const [, translucent] = COLUMNS;
      const color = blendAsMapLibre(
        'multiply',
        premultiply(raster.color, raster.alpha),
        premultiply(translucent.color, translucent.alpha)
      );
      const expected = color.slice(0, 3).map(value => (value + 1 - color[3]) * 255);
      for (const x of [SIZE / 4, (3 * SIZE) / 4]) {
        expectColor(pixel(image, x, SIZE / 2), expected, 4);
      }
    });

    test.each([
      ['a map', {}],
      ['a terrain', {hasTerrain: true, background: [240, 230, 200] as Rgb}]
    ])('follows a change of the mode on %s', async (_name, parts) => {
      for (const hasTiles of [false, true]) {
        for (const mode of ['normal', 'multiply', 'screen', 'normal'] as const) {
          const style: BlendStyle = {mode, hasTiles, ...parts};
          const image = await render([createBasemap(style)], {...getView(style), update: true});
          expectBlended(image, style);
        }
      }
    });
  });
}
