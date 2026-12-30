// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The places of symbols along lines and along the rings of polygons, against MapLibre GL JS: with a
 * `symbol-spacing` near the length of a symbol, or below it. Each case draws white symbols that may
 * overlap over black with both renderers, and compares the boxes around them. With
 * `VITE_LINE_LABEL_SPACING_OUTPUT=1`, the renders and the boxes are written to `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {getCoveredBox} from '../covered-box';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LINE_LABEL_SPACING_OUTPUT === '1';

/** The view shows one tile. */
const SCENE: ReferenceScene = {
  id: 'line-label-spacing',
  style: 'ofm-positron',
  center: [11.25, 11.1784],
  zoom: 4
};

/** Pixels between two inked pixels of one symbol, at most. */
const MAX_SYMBOL_GAP = 3;

type SpacingCase = {
  id: string;
  layout: Record<string, unknown>;
  geometry: 'line' | 'ring';
};

const DISC = {'icon-image': 'disc', 'icon-size': 0.5};

const CASES: SpacingCase[] = [
  {
    id: 'text longer than the spacing',
    geometry: 'line',
    layout: {'text-field': 'Road', 'symbol-spacing': 20}
  },
  {id: 'icons near each other', geometry: 'line', layout: {...DISC, 'symbol-spacing': 24}},
  {
    id: 'icons whose size does not count',
    geometry: 'line',
    layout: {...DISC, 'icon-size': 2, 'symbol-spacing': 80}
  },
  {
    id: 'text in a wide icon',
    geometry: 'line',
    layout: {
      'text-field': 'Road',
      'icon-image': 'disc',
      'icon-text-fit': 'width',
      'icon-text-fit-padding': [0, 40, 0, 40],
      'symbol-spacing': 80
    }
  },
  {id: 'icons along a ring', geometry: 'ring', layout: {...DISC, 'symbol-spacing': 60}},
  {id: 'text along a ring', geometry: 'ring', layout: {'text-field': 'Lake'}},
  {
    id: 'an icon in the middle of a ring',
    geometry: 'ring',
    layout: {...DISC, 'symbol-placement': 'line-center'}
  }
];

async function getStyle({layout, geometry}: SpacingCase): Promise<any> {
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const [longitude, latitude] = SCENE.center;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
  const toPosition = (point: number[]) => viewport.unproject(point);
  return {
    version: 8,
    glyphs,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {
      shapes: {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {},
          geometry:
            geometry === 'line'
              ? {
                  type: 'LineString',
                  coordinates: [
                    [30, 240],
                    [480, 270]
                  ].map(toPosition)
                }
              : {
                  type: 'Polygon',
                  coordinates: [
                    [
                      [120, 100],
                      [100, 400],
                      [420, 380],
                      [390, 120],
                      [120, 100]
                    ].map(toPosition)
                  ]
                }
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'shapes',
        layout: {
          'symbol-placement': 'line',
          'text-font': ['Noto Sans Regular'],
          'text-allow-overlap': true,
          'icon-allow-overlap': true,
          ...layout
        },
        // Text shows over the icon it is in.
        paint: {'text-color': '#ffffff', 'icon-color': layout['text-field'] ? '#400000' : '#ffffff'}
      }
    ]
  };
}

/** The boxes around the groups of white pixels, `left, top, right, bottom`. */
function getSymbolBoxes(pixels: Uint8ClampedArray): number[][] {
  const {width, height} = VIEWPORT;
  const getCoverage = (x: number, y: number) => pixels[(y * width + x) * 4 + 1] / 255;
  const isInked = Uint8Array.from({length: width * height}, (_, i) =>
    getCoverage(i % width, Math.floor(i / width)) >= 0.5 ? 1 : 0
  );
  const boxes: number[][] = [];
  for (let start = isInked.indexOf(1); start >= 0; start = isInked.indexOf(1, start)) {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    const open = [start];
    isInked[start] = 0;
    while (open.length) {
      const index = open.pop()!;
      const [x, y] = [index % width, Math.floor(index / width)];
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      const reach = MAX_SYMBOL_GAP + 1;
      for (let ny = Math.max(0, y - reach); ny <= Math.min(height - 1, y + reach); ny++) {
        for (let nx = Math.max(0, x - reach); nx <= Math.min(width - 1, x + reach); nx++) {
          if (isInked[ny * width + nx]) {
            isInked[ny * width + nx] = 0;
            open.push(ny * width + nx);
          }
        }
      }
    }
    boxes.push(getCoveredBox(getCoverage, box));
  }
  return boxes;
}

test.each(CASES)(
  'places $id as MapLibre GL JS does',
  async spacingCase => {
    const style = await getStyle(spacingCase);
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    const candidate = await renderBasemapLayer(style, SCENE);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const expected = getSymbolBoxes(reference.pixels);
    const actual = getSymbolBoxes(candidate.pixels);
    if (OUTPUT) {
      await writeComparison(
        `line-label-spacing-${spacingCase.id}`,
        [reference.pixels, candidate.pixels],
        {expected, actual}
      );
    }
    const message = JSON.stringify({expected, actual});
    expect(expected.length, message).toBeGreaterThan(0);
    expect(actual.length, message).toBe(expected.length);
    for (const box of expected) {
      const distances = actual.map(other =>
        Math.max(...box.map((side, i) => Math.abs(side - other[i])))
      );
      expect(Math.min(...distances), message).toBeLessThan(0.5);
    }
  },
  120_000
);
