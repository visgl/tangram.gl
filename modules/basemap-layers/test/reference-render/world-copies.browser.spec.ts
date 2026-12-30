// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The symbols on both sides of longitude 180, against MapLibre GL JS: a `MapView` with `repeat`
 * draws copies of the world, as MapLibre does by default. Each case draws white symbols over a dark
 * sea with both renderers, and compares the boxes around them. With `VITE_WORLD_COPIES_OUTPUT=1`,
 * the renders and the boxes are written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {getCoveredBoxes} from '../covered-box';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_WORLD_COPIES_OUTPUT === '1';

/** Pixels between two inked pixels of one symbol, at most. */
const MAX_SYMBOL_GAP = 3;

/** The places near longitude 180: their name, position and rank. */
const PLACES: [string, number, number, number][] = [
  ['West', 176, -16, 0],
  ['East', -176.5, -15, 0],
  // Text over longitude 180, from the west and from the east.
  ['Edge', 179.8, -17, 0],
  ['Over', -179.6, -18.5, 0],
  // Two labels that overlap.
  ['Near', 179.8, -13.5, 2],
  ['Other', -179.9, -13.4, 1],
  ['Greenwich', 0, -5, 0],
  ['Quarter', 90, -10, 0]
];
/** A straight road to the west of longitude 180, and a road around an island to the east of it. */
const ROADS: [string, number[][]][] = [
  ['Mainroad', [[174, -20], [179.9, -19.6]]],
  [
    'Islandroad',
    Array.from({length: 41}, (_, i) => [
      -177.8 - 1.5 * Math.cos((i / 20) * Math.PI),
      -18.5 + 1.5 * Math.sin((i / 20) * Math.PI)
    ])
  ]
];

type CopiesCase = {
  id: string;
  center?: [number, number];
  zoom?: number;
  pitch?: number;
  bearing?: number;
  /** The height of the view in pixels. */
  height?: number;
  layout?: Record<string, unknown>;
};

const CASES: CopiesCase[] = [
  {id: 'symbols in a view from the west'},
  {
    id: 'text that may overlap in a view from the east',
    center: [-179, -17],
    layout: {'text-allow-overlap': true}
  },
  {id: 'symbols on a pitched and turned map', pitch: 55, bearing: 40},
  {
    id: 'icons with text by their sort key',
    layout: {
      'icon-image': 'disc',
      'icon-size': 0.5,
      'text-offset': [0, 1.2],
      'symbol-sort-key': ['get', 'rank']
    }
  },
  {
    id: 'text with variable anchors',
    layout: {'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': 0.5}
  },
  // MapLibre GL JS shows no view that is higher than the world.
  {id: 'symbols of a map that is wider than the world', center: [80, 0], zoom: -1.2, height: 200}
];

async function getStyle({layout, zoom = 5}: CopiesCase): Promise<any> {
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  const toFeature = (properties: object, type: string, coordinates: unknown) => ({
    type: 'Feature',
    properties,
    geometry: {type, coordinates}
  });
  const text = {'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular']};
  const paint = {'text-color': '#ffffff', 'icon-color': '#ffffff'};
  const sea = [[-180, -80], [180, -80], [180, 80], [-180, 80], [-180, -80]];
  return {
    version: 8,
    glyphs,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      symbols: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [
            ...PLACES.map(([name, longitude, latitude, rank]) =>
              toFeature({name, rank}, 'Point', [longitude, latitude])
            ),
            ...ROADS.map(([name, line]) => toFeature({name}, 'LineString', line))
          ]
        }
      },
      sea: {type: 'geojson', data: {type: 'Polygon', coordinates: [sea]}}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      // Each copy covers what reaches into it from the west. A tile of zoom 0 draws its fills
      // beyond longitude 180 too, so there they can also cover symbols near it.
      ...(zoom > 1
        ? [{id: 'sea', type: 'fill', source: 'sea', paint: {'fill-color': '#000040'}}]
        : []),
      {
        id: 'roads',
        type: 'symbol',
        source: 'symbols',
        filter: ['==', ['geometry-type'], 'LineString'],
        layout: {...text, 'symbol-placement': 'line', 'text-size': 14, 'symbol-spacing': 120},
        paint
      },
      {
        id: 'places',
        type: 'symbol',
        source: 'symbols',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {...text, 'text-size': 18, ...layout},
        paint
      }
    ]
  };
}

/** The boxes around the white symbols, `left, top, right, bottom`. */
function getSymbolBoxes(pixels: Uint8ClampedArray): number[][] {
  const getCoverage = (x: number, y: number) => pixels[(y * VIEWPORT.width + x) * 4 + 1] / 255;
  return getCoveredBoxes(getCoverage, VIEWPORT, MAX_SYMBOL_GAP);
}

test.each(CASES)(
  'draws $id as MapLibre GL JS does',
  async copiesCase => {
    const {id, center = [179, -17], zoom = 5, pitch, bearing} = copiesCase;
    const scene: ReferenceScene = {id, style: 'ofm-positron', center, zoom};
    const {height} = VIEWPORT;
    VIEWPORT.height = copiesCase.height ?? height;
    try {
      const style = await getStyle(copiesCase);
      const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
      const candidate = await renderBasemapLayer(style, scene, {}, {pitch, bearing, repeat: true});
      expect(reference.problems).toEqual([]);
      expect(candidate.problems).toEqual([]);

      const expected = getSymbolBoxes(reference.pixels);
      const actual = getSymbolBoxes(candidate.pixels);
      if (OUTPUT) {
        await writeComparison(`world-copies-${id}`, [reference.pixels, candidate.pixels], {
          expected,
          actual
        });
      }
      const message = JSON.stringify({expected, actual});
      expect(expected.length, message).toBeGreaterThan(4);
      expect(actual.length, message).toBe(expected.length);
      for (const box of expected) {
        const distances = actual.map(other =>
          Math.max(...box.map((side, i) => Math.abs(side - other[i])))
        );
        expect(Math.min(...distances), message).toBeLessThan(0.5);
      }
    } finally {
      VIEWPORT.height = height;
    }
  },
  120_000
);
