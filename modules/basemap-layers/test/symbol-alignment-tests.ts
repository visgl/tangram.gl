// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  type Deck,
  MapView,
  WebMercatorViewport,
  _GlobeView as GlobeView,
  _GlobeViewport as GlobeViewport
} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import type {PlacementSymbol} from '../src/label-placement';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {type BackendPaintTestOptions, createBackendRenderer, SIZE} from './backend-paint-tests';
import {getColorBox} from './covered-box';

/**
 * The tests of `*-rotation-alignment` and `*-pitch-alignment` for one GPU backend: the shaders draw
 * each symbol in the box in which it is placed. The browser suite of this module runs them on
 * WebGL, and the rendering suite on WebGL and WebGPU. The comparisons with MapLibre GL JS test the
 * alignments themselves.
 */

/** Each alignment that turns or tilts a symbol, the color of its symbol and its place in the view. */
const SYMBOLS = [
  {color: 'red', rotation: 'map', pitch: 'map', place: [38, 38]},
  {color: 'green', rotation: 'map', pitch: 'viewport', place: [92, 40]},
  {color: 'blue', rotation: 'viewport', pitch: 'map', place: [46, 90]}
];
const COLORS = {red: '#ff0000', green: '#00ff00', blue: '#0000ff'} as Record<string, string>;

const VIEWS = {
  map: {
    view: new MapView({id: 'map'}),
    viewState: {longitude: 6, latitude: 26, zoom: 4, bearing: 35, pitch: 50},
    getViewport: (props: any) => new WebMercatorViewport(props)
  },
  globe: {
    view: new GlobeView({id: 'globe', resolution: 5}),
    viewState: {longitude: 6, latitude: 26, zoom: 1, bearing: 35, pitch: 0},
    getViewport: (props: any) => new GlobeViewport(props)
  }
};
type Mode = keyof typeof VIEWS;

/** The height of the ground in the test on a terrain, in meters. */
const GROUND = 1000;

/** An image of each color, of 24 by 12 pixels, and one that is red above and green below. */
const SPRITE = {
  ...Object.fromEntries(
    Object.keys(COLORS).map((color, i) => [
      color,
      {x: 0, y: 16 * i, width: 24, height: 12, pixelRatio: 1}
    ])
  ),
  halves: {x: 32, y: 0, width: 64, height: 64, pixelRatio: 1}
};

/** Serves the sprite, and DEM tiles of a flat ground. Other requests go to the network. */
async function fetchAsset(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const isTile = String(url).startsWith('https://dem.test/');
  if (!isTile && !String(url).startsWith('https://sprite.test/')) {
    return fetch(url, init);
  }
  if (String(url).endsWith('.json')) {
    return new Response(JSON.stringify(SPRITE));
  }
  const canvas = new OffscreenCanvas(256, 256);
  const context = canvas.getContext('2d')!;
  if (isTile) {
    // Terrarium: the height is red * 256 + green + blue / 256 - 32768.
    context.fillStyle = `rgb(${128 + Math.floor(GROUND / 256)}, ${GROUND % 256}, 0)`;
    context.fillRect(0, 0, 256, 256);
  } else {
    for (const [name, {x, y, width, height}] of Object.entries(SPRITE)) {
      context.fillStyle = COLORS[name] ?? COLORS.red;
      context.fillRect(x, y, width, height);
    }
    const {x, y, width, height} = SPRITE.halves;
    context.fillStyle = COLORS.green;
    context.fillRect(x, y + height / 2, width, height / 2);
  }
  return new Response(await canvas.convertToBlob({type: 'image/png'}));
}

type StyleOptions = {
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  /**
   * The line that each symbol is placed along, in degrees from its place. Only symbols with `map`
   * rotation alignment turn with it: the style has no others then.
   */
  along?: number[][];
  zoom?: number;
};

/** A style layer for each alignment, with one symbol. */
function getStyle(mode: Mode, {layout, paint, along, zoom}: StyleOptions): any {
  const {viewState, getViewport} = VIEWS[mode];
  const viewport = getViewport({
    ...viewState,
    zoom: zoom ?? viewState.zoom,
    width: SIZE,
    height: SIZE
  });
  const symbols = SYMBOLS.filter(({rotation}) => !along || rotation === 'map');
  return {
    version: 8,
    sprite: 'https://sprite.test/colors',
    sources: Object.fromEntries(
      symbols.map(({color, place}) => {
        const [longitude, latitude] = viewport.unproject(place);
        const geometry = along
          ? {type: 'LineString', coordinates: along.map(([x, y]) => [longitude + x, latitude + y])}
          : {type: 'Point', coordinates: [longitude, latitude]};
        return [color, {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}];
      })
    ),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      ...symbols.map(({color, rotation, pitch}) => ({
        id: color,
        type: 'symbol',
        source: color,
        layout: {
          'symbol-placement': along ? 'line-center' : 'point',
          'text-rotation-alignment': rotation,
          'text-pitch-alignment': pitch,
          'text-padding': 0,
          'text-allow-overlap': true,
          'icon-rotation-alignment': rotation,
          'icon-pitch-alignment': pitch,
          'icon-padding': 0,
          'icon-allow-overlap': true,
          ...('text-field' in layout ? {} : {'icon-image': color}),
          ...layout
        },
        paint: {'text-color': COLORS[color], ...paint}
      }))
    ]
  };
}

/** The box in which the symbol of a style layer is placed. */
function getPlacedBox(deck: Deck<any>, color: string): number[] {
  const viewport = deck.getViewports()[0];
  for (const layer of (deck as any).layerManager.getLayers()) {
    if (layer instanceof MVTLabelLayer && layer.id.includes(color)) {
      const symbols: PlacementSymbol[] = [];
      layer.getPlacementSymbols(viewport, 0, symbols);
      if (symbols.length) {
        // Placement adds a margin around the view.
        return (symbols[0].icon ?? symbols[0].text)!.box!.map(value => value - 100);
      }
    }
  }
  throw new Error(`No ${color} symbol`);
}

const ICON = {'icon-size': 1.5, 'icon-anchor': 'bottom-left', 'icon-rotate': 20};
const TRANSLATE = {'icon-translate': [-12, 16], 'icon-translate-anchor': 'viewport'};
/** To the west: a symbol kept upright turns around. */
const LINE = [
  [6, 1],
  [-6, -1]
];

type DrawOptions = {
  viewState?: Record<string, unknown>;
  /** Whether the style replaces the last one in the same Deck: its shaders are compiled. */
  update?: boolean;
  inspect?: (deck: Deck<any>) => void;
};

/** Returns a function that draws a style. */
function createStyleRenderer(options: BackendPaintTestOptions) {
  const render = createBackendRenderer(options);
  return (mode: Mode, style: any, {viewState, ...renderOptions}: DrawOptions = {}) =>
    render(
      [
        new BasemapLayer({
          id: 'basemap',
          mode,
          style,
          labelPlacementInterval: 0,
          loadOptions: {fetch: fetchAsset}
        })
      ],
      {
        view: VIEWS[mode].view,
        viewState: {...VIEWS[mode].viewState, ...viewState},
        ...renderOptions
      }
    );
}

/** Draws a style with a renderer of `createStyleRenderer`. By color: the drawn and placed box. */
async function drawSymbols(
  render: ReturnType<typeof createStyleRenderer>,
  mode: Mode,
  style: any,
  options: DrawOptions = {}
): Promise<Record<string, number[][]>> {
  const colors = Object.keys(COLORS);
  const boxes: Record<string, number[][]> = {};
  const image = await render(mode, style, {
    ...options,
    inspect: deck => {
      for (const color of colors.filter(name => name in style.sources)) {
        boxes[color] = [getPlacedBox(deck, color)];
      }
    }
  });
  for (const [color, box] of Object.entries(boxes)) {
    box.unshift(getColorBox(image, colors.indexOf(color)));
  }
  return boxes;
}

/** Compares the boxes of an icon. Its sharp corners cover only a small part of a pixel. */
function expectSameBox(drawn: number[], expected: number[], name: string): void {
  const message = `${name} ${JSON.stringify({drawn, expected})}`;
  drawn.forEach((value, k) => expect(Math.abs(value - expected[k]), message).toBeLessThan(1.5));
}

/** Registers the symbol alignment tests for one GPU backend. */
export function defineSymbolAlignmentTests(options: BackendPaintTestOptions): void {
  const render = createStyleRenderer(options);

  describe.each(['map', 'globe'] as const)(`${options.deviceType} symbol alignment on a %s`, mode => {
    test.each<[string, StyleOptions[]]>([
      ['icons, also translated,', [{layout: ICON}, {layout: ICON, paint: TRANSLATE}]],
      [
        'icons along lines, also kept upright,',
        [
          {layout: ICON, along: LINE},
          {layout: {...ICON, 'icon-keep-upright': true}, along: LINE}
        ]
      ]
    ])('%s are drawn where they are placed', async (_, styles) => {
      for (const [i, style] of styles.entries()) {
        const boxes = await drawSymbols(render, mode, getStyle(mode, style), {update: i > 0});
        for (const [color, [drawn, placed]] of Object.entries(boxes)) {
          expectSameBox(drawn, placed, `${color}, style ${i}`);
        }
      }
    });

    // MapLibre GL JS reads a rotation alignment that depends on the data as `auto`.
    test('a rotation alignment from the data is the default', async () => {
      const auto = {...ICON, 'icon-rotation-alignment': 'auto'};
      const fromData = {
        ...ICON,
        'icon-rotation-alignment': ['match', ['get', 'kind'], 'a', 'map', 'viewport']
      };
      let isFirst = true;
      for (const along of [LINE, undefined]) {
        const expected = await drawSymbols(render, mode, getStyle(mode, {layout: auto, along}), {
          update: !isFirst
        });
        isFirst = false;
        const style = getStyle(mode, {layout: fromData, along});
        const actual = await drawSymbols(render, mode, style, {update: true});
        expect(Object.keys(actual).length).toBeGreaterThan(0);
        expect(actual).toEqual(expected);
      }
    });

    test('text is drawn in the middle of its box', async () => {
      const layout = {'text-field': 'HHH', 'text-size': 18};
      const boxes = await drawSymbols(render, mode, getStyle(mode, {layout}));
      for (const [color, [drawn, placed]] of Object.entries(boxes)) {
        const message = `${color} ${JSON.stringify({drawn, placed})}`;
        for (const k of [0, 1]) {
          const [before, after] = [drawn[k] - placed[k], placed[k + 2] - drawn[k + 2]];
          expect(before + after, message).toBeGreaterThan(0);
          expect(before + after, message).toBeLessThan(12);
          expect(Math.abs(before - after), message).toBeLessThan(4);
        }
      }
    });
  });

  test(`${options.deviceType}: a large icon on the ground has the perspective of the ground`, async () => {
    const {longitude, latitude} = VIEWS.map.viewState;
    const data = {type: 'Point', coordinates: [longitude, latitude]};
    // Without a bearing, `viewport` rotation is as `map` rotation, which deck.gl draws.
    const [expected, drawn] = [[], []] as number[][][];
    for (const [rotation, boxes] of [['map', expected], ['viewport', drawn]] as const) {
      const style = {
        version: 8,
        sprite: 'https://sprite.test/colors',
        sources: {icon: {type: 'geojson', data}},
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
          {
            id: 'icon',
            type: 'symbol',
            source: 'icon',
            layout: {
              'icon-image': 'halves',
              'icon-size': 1.5,
              'icon-rotation-alignment': rotation,
              'icon-pitch-alignment': 'map'
            }
          }
        ]
      };
      const viewState = {bearing: 0, pitch: 60};
      const image = await render('map', style, {viewState, update: boxes === drawn});
      boxes.push(getColorBox(image, 0), getColorBox(image, 1));
    }
    expectSameBox(drawn[0], expected[0], 'red half');
    expectSameBox(drawn[1], expected[1], 'green half');
  });
}

/**
 * Registers the test on a terrain for one GPU backend. It is apart: on the software renderer, the
 * first frame with a terrain is slow on WebGPU.
 */
export function defineSymbolAlignmentTerrainTests(options: BackendPaintTestOptions): void {
  const render = createStyleRenderer(options);

  test(`${options.deviceType}: icons lie on a terrain as on flat ground`, async () => {
    const zoom = 13;
    // With an `icon-offset`, the size of an icon does not change with its depth.
    const style = getStyle('map', {layout: {...ICON, 'icon-offset': [2, 3]}, zoom});
    const flat = await drawSymbols(render, 'map', style, {viewState: {zoom}});
    const dem = {
      type: 'raster-dem',
      tiles: ['https://dem.test/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 12
    };
    const raised = await drawSymbols(
      render,
      'map',
      {...style, sources: {...style.sources, dem}, terrain: {source: 'dem'}},
      // The camera is as far above the ground as before.
      {viewState: {zoom, position: [0, 0, GROUND]}}
    );
    for (const {color} of SYMBOLS.filter(({pitch}) => pitch === 'map')) {
      expectSameBox(raised[color][0], flat[color][0], color);
    }
  });
}
