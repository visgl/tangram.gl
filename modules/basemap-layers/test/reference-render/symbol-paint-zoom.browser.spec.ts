// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The paint of symbols between two integer zooms, against MapLibre GL JS, which evaluates it at each
 * zoom. One picture has a symbol for each paint property. Both renderers draw the same glyphs and
 * images over black, so their pixels are compared one by one. With
 * `VITE_SYMBOL_PAINT_ZOOM_OUTPUT=1`, the renders and the measured values are written to
 * `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_PAINT_ZOOM_OUTPUT === '1';

/** Between two steps of 0.25 zoom levels. The view shows the symbols of one tile. */
const SCENE: ReferenceScene = {
  id: 'symbol-paint-zoom',
  style: 'ofm-positron',
  center: [11.25, 11.1784],
  zoom: 4.2
};

/** A value that is `from` at zoom 4 and `to` at zoom 5. */
const byZoom = (from: unknown, to: unknown) => ['interpolate', ['linear'], ['zoom'], 4, from, 5, to];

const TEXT = {'text-field': 'HB', 'text-size': 48};
const SDF_ICON = {'icon-image': 'disc', 'icon-size': 2};
const ICON = {'icon-image': 'other:framed'};
const TEXT_PAINT = {'text-color': '#ffffff', 'text-halo-color': '#ff0000', 'text-halo-width': 4};
const ICON_PAINT = {'icon-color': '#ffffff', 'icon-halo-color': '#ff0000', 'icon-halo-width': 6};

/** The layout and the paint of each symbol, by its name. */
type Symbols = Record<string, [layout: object, paint: object]>;

const SYMBOLS: Symbols = {
  'text-color': [TEXT, {...TEXT_PAINT, 'text-color': byZoom('#ff0000', '#00ffff')}],
  'text-opacity': [TEXT, {...TEXT_PAINT, 'text-opacity': byZoom(0, 1)}],
  'text-halo-color': [
    TEXT,
    {...TEXT_PAINT, 'text-halo-color': byZoom('rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 1)')}
  ],
  'text-halo-width': [TEXT, {...TEXT_PAINT, 'text-halo-width': byZoom(0, 20)}],
  'text-halo-blur': [TEXT, {...TEXT_PAINT, 'text-halo-blur': byZoom(0, 10)}],
  'text-halo-width with a size and a color of the feature': [
    {...TEXT, 'text-size': ['get', 'size']},
    {
      'text-color': ['get', 'color'],
      'text-opacity': byZoom(1, 0),
      'text-halo-color': ['get', 'haloColor'],
      'text-halo-width': byZoom(0, 20)
    }
  ],
  'icon-color': [SDF_ICON, {...ICON_PAINT, 'icon-color': byZoom('#ff0000', '#00ffff')}],
  'icon-opacity': [SDF_ICON, {...ICON_PAINT, 'icon-opacity': byZoom(0, 1)}],
  'icon-halo-color': [
    SDF_ICON,
    {...ICON_PAINT, 'icon-halo-color': byZoom('rgba(255, 0, 0, 0)', 'rgba(0, 0, 255, 1)')}
  ],
  'icon-halo-width': [SDF_ICON, {...ICON_PAINT, 'icon-halo-width': byZoom(0, 30)}],
  'icon-halo-blur': [SDF_ICON, {...ICON_PAINT, 'icon-halo-blur': byZoom(0, 20)}],
  // The color, which is transparent at this zoom, is not for an image with its own colors.
  'icon-opacity of an image': [
    ICON,
    {'icon-opacity': byZoom(0, 1), 'icon-color': byZoom('rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)')}
  ]
};

/** Symbols with an opacity a little below and a little above 0.1. */
const FAINT_SYMBOLS: Symbols = Object.fromEntries(
  ['text', 'icon'].flatMap(part =>
    [0.09, 0.12].flatMap(opacity =>
      Object.entries({
        constant: opacity,
        'by zoom': byZoom(0, 5 * opacity),
        'by feature': ['*', opacity, ['get', 'one']]
      }).map(([kind, value]) => [
        `${part}-opacity ${opacity} ${kind}`,
        part === 'text'
          ? [TEXT, {...TEXT_PAINT, 'text-opacity': value}]
          : [SDF_ICON, {...ICON_PAINT, 'icon-opacity': value}]
      ])
    )
  )
);

const COLUMNS = 4;
const CELL = 128;
/** The middle of the cell of a symbol, in pixels. */
const getCenter = (index: number) => [
  CELL * ((index % COLUMNS) + 0.5),
  CELL * (Math.floor(index / COLUMNS) + 1)
];
/**
 * How far the image with its own colors is from the middle of its cell, in pixels. Both renderers
 * take the nearest pixel of this image. If one of its edges is near the middle of a pixel, an error
 * of less than 0.1 pixels adds or removes a row of pixels. At this place, on a map and on a globe,
 * no edge is.
 */
const IMAGE_OFFSET = [0.35, 0.7];

async function getStyle(symbols: Symbols, isGlobe: boolean): Promise<any> {
  const names = Object.keys(symbols);
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const [longitude, latitude] = SCENE.center;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
  return {
    version: 8,
    glyphs,
    sprite: [
      {id: 'default', url: toFixtureUrl('https://sprites/sdf-disc')},
      {id: 'other', url: toFixtureUrl('https://sprites/icon-text-fit')}
    ],
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    sources: Object.fromEntries(
      names.map((name, i) => {
        const properties = {one: 1, size: 48, color: '#ffff00', haloColor: '#0080ff'};
        const offset = name === 'icon-opacity of an image' ? IMAGE_OFFSET : [0, 0];
        const place = getCenter(i).map((center, k) => center + offset[k]);
        const geometry = {type: 'Point', coordinates: viewport.unproject(place)};
        // Without a buffer, a symbol is in one tile only.
        return [name, {type: 'geojson', buffer: 0, data: {type: 'Feature', properties, geometry}}];
      })
    ),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      ...names.map(name => ({
        id: name,
        type: 'symbol',
        source: name,
        layout: {
          'text-font': ['Noto Sans Regular'],
          'text-allow-overlap': true,
          'icon-allow-overlap': true,
          ...symbols[name][0]
        },
        paint: symbols[name][1]
      }))
    ]
  };
}

const renderGlobe = createGlobeRenderer();

/** Draws symbols with MapLibre GL JS and with `BasemapLayer`, and compares the cell of each one. */
async function compareSymbols(symbols: Symbols, place: string) {
  const style = await getStyle(symbols, place === 'globe');
  const {zoom, center} = SCENE;
  const reference = (await renderMapLibre(structuredClone(style), SCENE)).pixels;
  const candidate =
    place === 'globe'
      ? await renderGlobe(style, {longitude: center[0], latitude: center[1], zoom})
      : (await renderBasemapLayer(style, SCENE)).pixels;

  const measured = Object.keys(symbols).map((name, index) => {
    const [centerX, centerY] = getCenter(index);
    const isInked = (pixels: ArrayLike<number>, pixel: number) =>
      [0, 1, 2].some(k => pixels[pixel + k] > 10);
    let inked = 0;
    let candidateInked = 0;
    let largest = 0;
    let sum = 0;
    for (let y = centerY - CELL / 2; y < centerY + CELL / 2; y++) {
      for (let x = centerX - CELL / 2; x < centerX + CELL / 2; x++) {
        const pixel = (y * VIEWPORT.width + x) * 4;
        const differences = [0, 1, 2].map(k => candidate[pixel + k] - reference[pixel + k]);
        inked += isInked(reference, pixel) ? 1 : 0;
        candidateInked += isInked(candidate, pixel) ? 1 : 0;
        largest = Math.max(largest, ...differences.map(Math.abs));
        sum += Math.max(...differences.map(Math.abs));
      }
    }
    return {name, inked, candidateInked, largest, mean: sum / inked};
  });
  return {reference, candidate, measured};
}

test('symbols with an opacity below 0.1 are not drawn, as in MapLibre GL JS', async () => {
  const {measured} = await compareSymbols(FAINT_SYMBOLS, 'map');
  const visible = Object.keys(FAINT_SYMBOLS).filter(name => name.includes('0.12'));
  expect(measured.filter(({inked}) => inked > 0).map(({name}) => name)).toEqual(visible);
  expect(measured.filter(({candidateInked}) => candidateInked > 0).map(({name}) => name)).toEqual(
    visible
  );
}, 120_000);

test.each(['map', 'globe'])('the paint of symbols on a %s is that of MapLibre GL JS', async place => {
  const {reference, candidate, measured} = await compareSymbols(SYMBOLS, place);
  if (OUTPUT) {
    await writeComparison(`symbol-paint-zoom-${place}`, [reference, candidate], measured);
  }
  for (const {name, inked, largest, mean} of measured) {
    const message = JSON.stringify({name, inked, largest, mean});
    expect.soft(inked, message).toBeGreaterThan(300);
    // At steps of 0.25 zoom levels, each symbol has a difference above 40, and 16 on average.
    expect.soft(largest, message).toBeLessThan(30);
    expect.soft(mean, message).toBeLessThan(8);
  }
}, 120_000);
