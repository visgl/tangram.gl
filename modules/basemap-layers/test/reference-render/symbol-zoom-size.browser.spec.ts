// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The layout properties of symbols between two integer zooms, measured against MapLibre GL JS:
 * `text-size` and `icon-size`, which change with each zoom, and the others, which keep their value of
 * the integer zoom. Each case draws a red, a green and a blue symbol over black with both renderers,
 * and compares the box around the pixels of each symbol. With `VITE_SYMBOL_ZOOM_SIZE_OUTPUT=1`, the renders and the boxes of
 * each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {getColorBox} from '../covered-box';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_ZOOM_SIZE_OUTPUT === '1';

const COLORS = ['#ff0000', '#00ff00', '#0000ff'];
// The middle of a tile at zoom 4, far from the symbols of other tiles.
const CENTER: [number, number] = [11.25, 11];
const LATITUDES = [14.5, 11.3, 7.5];

/** A size that is `size` at zoom 4. */
type GetSize = (size: number) => unknown;
const byZoom =
  (type: string, stops: [number, number][]): GetSize =>
  size =>
    [
      ...(type === 'step' ? ['step', ['zoom'], size] : ['interpolate', [type], ['zoom']]),
      ...stops.flatMap(([zoom, factor]) => [zoom, factor * size])
    ];
const byBoth =
  (stops: [number, number][]): GetSize =>
  size =>
    [
      'interpolate',
      ['linear'],
      ['zoom'],
      ...stops.flatMap(([zoom, factor]) => [zoom, ['*', factor * size, ['get', 'scale']]])
    ];

const SIZES: Record<string, GetSize> = {
  'by zoom': byZoom('linear', [
    [4, 1],
    [5, 2]
  ]),
  // A size by zoom only is at most that at the next integer zoom.
  'by zoom, smaller at the next zoom': byZoom('linear', [
    [4, 2],
    [5, 1]
  ]),
  'by zoom, in steps': byZoom('step', [
    [4.2, 1.25],
    [5, 1.5]
  ]),
  'by zoom and feature': byBoth([
    [4, 1],
    [5, 2]
  ]),
  // The stop at 4.5 lies between the two zooms at which MapLibre GL JS evaluates the size.
  'by zoom and feature, with other stops': byBoth([
    [2, 0.5],
    [4.5, 1],
    [6, 2]
  ])
};

type SymbolKind = {
  getLayout: (getSize: GetSize) => Record<string, unknown>;
  paint?: Record<string, unknown>;
  isLine?: boolean;
};
const ALONG_LINE = {'symbol-placement': 'line-center'};
const TEXT_HALO = {'text-halo-width': 4, 'text-halo-color': ['get', 'color']};

/** Three symbols for each picture. */
const PICTURES: Record<string, SymbolKind[]> = {
  'with offsets': [
    {getLayout: size => ({'text-field': 'HHHH', 'text-size': size(20), 'text-offset': [0, 1]})},
    {getLayout: size => ({'icon-image': 'disc', 'icon-size': size(1), 'icon-offset': [10, 0]})},
    {
      getLayout: size => ({
        'text-field': 'HHHHHH',
        'text-size': size(16),
        'text-offset': [0, 0.5],
        ...ALONG_LINE
      }),
      isLine: true
    }
  ],
  'with halos': [
    {getLayout: size => ({'text-field': 'HH', 'text-size': size(28)}), paint: TEXT_HALO},
    {
      getLayout: size => ({'icon-image': 'disc', 'icon-size': size(1.5)}),
      paint: {'icon-halo-width': 5, 'icon-halo-color': ['get', 'color']}
    },
    {
      getLayout: size => ({'text-field': 'HHH', 'text-size': size(28), ...ALONG_LINE}),
      paint: TEXT_HALO,
      isLine: true
    }
  ],
  'with other layouts': [
    {
      getLayout: size => ({
        'text-field': 'HHHH',
        'text-size': size(16),
        'icon-image': 'disc',
        'icon-size': size(1),
        'icon-text-fit': 'both',
        'icon-text-fit-padding': [5, 5, 5, 5]
      })
    },
    {
      getLayout: size => ({
        'text-field': 'HHH',
        'text-size': size(20),
        'text-variable-anchor': ['left'],
        'text-radial-offset': 1,
        'text-padding': 4
      })
    },
    {
      getLayout: size => ({
        'text-field': 'HH HH HH',
        'text-size': size(16),
        'text-max-width': 2.5,
        'text-letter-spacing': 0.2,
        'text-anchor': 'top-left'
      })
    }
  ]
};

/** A style with a source and a symbol layer for each symbol. */
async function getStyle(
  symbols: {layout: object; paint?: object; geometry: object}[],
  isGlobe = false
): Promise<any> {
  const reference = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    glyphs: reference.glyphs,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    sources: Object.fromEntries(
      symbols.map(({geometry}, i) => {
        const properties = {color: COLORS[i], scale: 1.2};
        const data = {type: 'Feature', properties, geometry};
        return [`source-${i}`, {type: 'geojson', data}];
      })
    ),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      ...symbols.map(({layout, paint}, i) => ({
        id: `symbols-${i}`,
        type: 'symbol',
        source: `source-${i}`,
        layout: {'text-font': ['Noto Sans Regular'], ...layout},
        paint: {'text-color': ['get', 'color'], 'icon-color': ['get', 'color'], ...paint}
      }))
    ]
  };
}

type View = {place: 'map' | 'globe'; zoom: number; pitch?: number};

/** The box around each symbol, as MapLibre GL JS and as `BasemapLayer` draw it. */
async function getBoxes(name: string, style: any, view: View): Promise<number[][][]> {
  const {place, zoom, pitch = 0} = view;
  const scene = {id: 'symbol-zoom-size', style: 'ofm-positron', center: CENTER, zoom} as const;
  const reference = await renderMapLibre(structuredClone(style), scene, {pitch});
  const candidate =
    place === 'globe'
      ? await renderGlobe(style, {longitude: CENTER[0], latitude: CENTER[1], zoom, pitch})
      : (await renderBasemapLayer(style, scene, {}, {pitch})).pixels;
  const [expected, actual] = [reference.pixels, candidate].map(data =>
    COLORS.map((_, channel) => getColorBox({data, ...VIEWPORT}, channel))
  );
  if (OUTPUT) {
    const file = `symbol-zoom-size-${place}-${pitch}-${zoom}-${name}`;
    await writeComparison(file, [reference.pixels, candidate], {expected, actual});
  }
  return [expected, actual];
}

const renderGlobe = createGlobeRenderer();

async function compareSizes(pictureName: string, sizeName: string, view: View): Promise<void> {
  const symbols = PICTURES[pictureName].map(({getLayout, paint, isLine}, i) => ({
    layout: {
      'text-allow-overlap': true,
      'icon-allow-overlap': true,
      ...getLayout(SIZES[sizeName])
    },
    paint,
    geometry: isLine
      ? {
          type: 'LineString',
          coordinates: [-7, 7].map(reach => [CENTER[0] + reach, LATITUDES[i]])
        }
      : {type: 'Point', coordinates: [CENTER[0], LATITUDES[i]]}
  }));
  const style = await getStyle(symbols, view.place === 'globe');
  const [expected, actual] = await getBoxes(`${pictureName}-${sizeName}`, style, view);
  expectSameBoxes(expected, actual);
}

/** The largest distance between two sides of a box. */
const getDistance = (first: number[], second: number[]) =>
  Math.max(...first.map((side, i) => Math.abs(side - second[i])));

/** Each symbol has the same box in both renderers, or none. */
function expectSameBoxes(expected: number[][], actual: number[][]): void {
  expected.forEach((box, i) => {
    const message = JSON.stringify({symbol: i, expected: box, actual: actual[i]});
    expect.soft(isDrawn(actual[i]), message).toBe(isDrawn(box));
    if (isDrawn(box)) {
      expect.soft(getDistance(box, actual[i]), message).toBeLessThan(0.5);
    }
  });
}

/** Whether a color has pixels in a picture. */
const isDrawn = (box: number[]) => box.every(Number.isFinite);

describe.each(Object.keys(PICTURES))('symbols between two integer zooms, %s', picture => {
  // One picture has all sizes, and the others have those that the shaders draw in different ways.
  const sizes = picture === 'with offsets' ? Object.keys(SIZES) : ['by zoom', 'by zoom and feature'];
  test.each(sizes)('a size %s has the size of MapLibre GL JS', size =>
    compareSizes(picture, size, {place: 'map', zoom: 4.24})
  );

  test.each([
    ['a pitched map', {place: 'map', zoom: 4.9, pitch: 50}],
    ['a globe', {place: 'globe', zoom: 4.24}]
  ] as [string, View][])('on %s', (_, view) => compareSizes(picture, 'by zoom and feature', view));
});

const TEXT = {'text-field': 'HH', 'text-size': 20};
const ICON = {'icon-image': 'disc'};
/** Layout properties, two values of each, and the other properties of the symbol. */
const LAYOUTS: [name: string, before: unknown, after: unknown, layout: object][] = [
  ['text-field', 'HH', 'HHHH', {'text-size': 20}],
  ['text-offset', [0, 0], [0, 1], TEXT],
  ['text-radial-offset', 0, 1, {...TEXT, 'text-variable-anchor': ['top']}],
  ['text-letter-spacing', 0, 0.5, TEXT],
  ['text-max-width', 10, 2, {...TEXT, 'text-field': 'HH HH'}],
  ['text-line-height', 1, 2, {...TEXT, 'text-field': 'HH\nHH'}],
  ['text-anchor', 'center', 'left', TEXT],
  ['text-transform', 'none', 'uppercase', {...TEXT, 'text-field': 'nn'}],
  ['text-rotate', 0, 90, TEXT],
  ['icon-offset', [0, 0], [0, 10], ICON],
  ['icon-anchor', 'center', 'left', ICON],
  ['icon-text-fit-padding', [0, 0, 0, 0], [8, 8, 8, 8], {...TEXT, ...ICON, 'icon-text-fit': 'both'}]
];
const getLiteral = (value: unknown) => (Array.isArray(value) ? ['literal', value] : value);
const byStep = (before: unknown, after: unknown) =>
  ['step', ['zoom'], getLiteral(before), 4.5, getLiteral(after)];

test.each([0, 3, 6, 9])('other layout properties have their value of zoom 4, from property %i', async start => {
  const cases = LAYOUTS.slice(start, start + 3);
  const getSymbolStyle = (getValue: (before: unknown, after: unknown) => unknown) =>
    getStyle(
      cases.map(([name, before, after, layout], i) => ({
        layout: {...layout, [name]: getValue(before, after)},
        geometry: {type: 'Point', coordinates: [CENTER[0], LATITUDES[i]]}
      }))
    );
  const view: View = {place: 'map', zoom: 4.8};
  const [expected, actual] = await getBoxes(`layout-${start}`, await getSymbolStyle(byStep), view);
  expectSameBoxes(expected, actual);
  // The symbols are different with the value that the expression has at the zoom of the view.
  const scene = {id: 'symbol-zoom-size', style: 'ofm-positron', center: CENTER, zoom: view.zoom} as const;
  const {pixels} = await renderMapLibre(await getSymbolStyle((_, after) => after), scene);
  expected.forEach((box, i) => {
    const other = getColorBox({data: pixels, ...VIEWPORT}, i);
    expect.soft(getDistance(box, other), cases[i][0]).toBeGreaterThan(3);
  });
});

/**
 * Which of three symbols are drawn at `zoom`. The second one is `distance` pixels from the first
 * one, and is placed before it. The third one is far from both. Both renderers draw the same.
 */
async function getDrawnSymbols(
  name: string,
  distance: number,
  layouts: [first: object, second?: object],
  zoom = 4.1
): Promise<boolean[]> {
  const pixelsPerDegree = (512 / 360) * 2 ** zoom;
  const [first, second = first] = layouts;
  const symbols = [0, distance, 200].map((x, i) => ({
    layout: i === 1 ? second : first,
    geometry: {type: 'Point', coordinates: [CENTER[0] + x / pixelsPerDegree, CENTER[1]]}
  }));
  const style = await getStyle(symbols);
  const [expected, actual] = await getBoxes(`${name}-${distance}`, style, {place: 'map', zoom});
  expectSameBoxes(expected, actual);
  return expected.map(isDrawn);
}

const getText = (size: unknown, padding: unknown = 0) => ({
  'text-field': 'HH',
  'text-size': size,
  'text-padding': padding
});

test.each([
  // The width of two capital letters is about 18 pixels at zoom 4.1, and 36 at zoom 5.
  {name: 'text', layout: getText(SIZES['by zoom'](12)), near: 27, far: 45},
  {
    name: 'icons',
    // The image is 32 pixels wide at size 1.
    layout: {'icon-image': 'disc', 'icon-size': SIZES['by zoom'](1), 'icon-padding': 0},
    near: 50,
    far: 72
  }
])('$name collide at the size at the next integer zoom', async ({name, layout, near, far}) => {
  // The symbols do not touch as they are drawn: only those at zoom 5 do.
  expect(await getDrawnSymbols(name, near, [layout])).toEqual([false, true, true]);
  expect(await getDrawnSymbols(name, far, [layout])).toEqual([true, true, true]);
});

test('text that has no size at the next integer zoom takes the room of its padding', async () => {
  const fading = byBoth([
    [4, 1],
    [5, 0]
  ])(12);
  expect(await getDrawnSymbols('fading', 28, [getText(fading)])).toEqual([true, true, true]);
  // The first text reaches 9 pixels to each side.
  const layouts: [object, object] = [getText(12), getText(0, 10)];
  expect(await getDrawnSymbols('padding', 15, layouts)).toEqual([false, false, true]);
  expect(await getDrawnSymbols('padding', 30, layouts)).toEqual([true, false, true]);
});

test('symbols collide with their padding of the integer zoom', async () => {
  const text = getText(12, byStep(0, 20));
  const icon = {...ICON, 'icon-size': 0.5, 'icon-padding': byStep([0], [20])};
  expect(await getDrawnSymbols('text-padding', 30, [text], 4.8)).toEqual([true, true, true]);
  expect(await getDrawnSymbols('icon-padding', 30, [icon], 4.8)).toEqual([true, true, true]);
});
