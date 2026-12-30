// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Compares formatted text, with sizes, colors and alignments of its own, with MapLibre GL JS: the
// place and the area of the ink of each section, which the test draws in a color of its own.

import '@fontsource/noto-sans/latin-400.css';
import {beforeAll, describe, expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
/** The most an edge of a section's ink may lie from MapLibre's, in pixels. */
const EDGE_TOLERANCE = 1;
/** The most the area of a section's ink may differ from MapLibre's. */
const AREA_TOLERANCE = 0.05;

/** The section colors, each a channel of the pixels. */
const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

const CASES: Record<string, {field: unknown; layout?: Record<string, unknown>}> = {
  'sizes on one line': {
    field: ['format', 'Hxg', {}, 'Hxg', {'font-scale': 0.6}, 'Hxg', {'font-scale': 1.6}]
  },
  'a small second line': {
    field: ['format', 'Hamburg\n', {}, 'Moin', {'font-scale': 0.7}]
  },
  'small lines only': {
    field: ['format', 'Hamburg\n', {'font-scale': 0.8}, 'Moin', {'font-scale': 0.6}]
  },
  'an anchor and an offset': {
    field: ['format', 'Hamburg\n', {}, 'Moin', {'font-scale': 1.4}],
    layout: {'text-anchor': 'top-left', 'text-offset': [1, 0.5], 'text-justify': 'left'}
  },
  'a variable anchor': {
    field: ['format', 'Hamburg\n', {}, 'Moin', {'font-scale': 0.5}],
    layout: {'text-variable-anchor': ['top'], 'text-radial-offset': 0.5}
  },
  'an empty first line': {
    field: ['format', '\n', {}, 'Moin', {'font-scale': 1.2}]
  },
  'fonts of sections': {
    field: [
      'format',
      'Hamburg ',
      {'text-font': ['literal', ['Noto Sans Bold']]},
      'Moin ',
      {},
      'Hafen',
      {'text-font': ['literal', ['Noto Sans Italic']], 'font-scale': 1.2}
    ],
    layout: {'text-max-width': 20}
  },
  'wrapped sections': {
    field: ['format', 'Hamburg and ', {}, 'its large harbor ', {'font-scale': 1.3}, 'city', {}],
    layout: {'text-max-width': 6, 'text-letter-spacing': 0.1}
  }
};

/** The bounds and the area of the ink of each color channel. */
function getInk(pixels: Uint8ClampedArray) {
  return COLORS.map((_, channel) => {
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    let area = 0;
    for (let i = 0; i < pixels.length / 4; i++) {
      const value = pixels[i * 4 + channel] / 255;
      area += value;
      if (value > 0.5) {
        const x = i % VIEWPORT.width;
        const y = Math.floor(i / VIEWPORT.width);
        bounds[0] = Math.min(bounds[0], x);
        bounds[1] = Math.min(bounds[1], y);
        bounds[2] = Math.max(bounds[2], x);
        bounds[3] = Math.max(bounds[3], y);
      }
    }
    return {bounds, area};
  });
}

/** Gives each section of a `format` expression its color. */
function addSectionColors(field: unknown): unknown {
  let section = 0;
  return (field as unknown[]).map(value =>
    typeof value === 'object' ? {...value, 'text-color': COLORS[section++]} : value
  );
}

/** Labels at the center of the scene and 60 pixels below it, in fonts and colors of their own. */
const FONT_LABELS = [
  {properties: {name: 'Hamburg', font: 'regular', color: COLORS[0]}, dy: 0},
  {properties: {name: 'Hamburg', font: 'bold', color: COLORS[1]}, dy: 60}
];

/** Checks the ink of each color against that of MapLibre. */
async function expectSameInk(style: any): Promise<void> {
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  const maplibre = await renderMapLibre(structuredClone(style), SCENE);
  expect(candidate.problems).toEqual([]);
  const measured = getInk(candidate.pixels);
  const expected = getInk(maplibre.pixels);
  expect(expected.reduce((sum, {area}) => sum + area, 0)).toBeGreaterThan(50);
  expected.forEach(({bounds, area}, section) => {
    if (area) {
      bounds.forEach((edge, i) => {
        expect(Math.abs(measured[section].bounds[i] - edge)).toBeLessThanOrEqual(EDGE_TOLERANCE);
      });
      expect(Math.abs(measured[section].area / area - 1)).toBeLessThan(AREA_TOLERANCE);
    }
  });
}

describe('format expressions in text-field', () => {
  beforeAll(async () => {
    await document.fonts.load('400 16px "Noto Sans"');
  });

  test('draw each label in its own text-font as MapLibre', async () => {
    const reference = await loadReferenceStyle(SCENE.style);
    // Degrees of latitude per pixel at the center of the scene.
    const [longitude, latitude] = SCENE.center;
    const step =
      (360 / (512 * 2 ** SCENE.zoom)) * Math.cos((latitude * Math.PI) / 180);
    await expectSameInk({
      version: 8,
      glyphs: reference.glyphs,
      sources: {
        points: {
          type: 'geojson',
          data: {
            type: 'FeatureCollection',
            features: FONT_LABELS.map(({properties, dy}) => ({
              type: 'Feature',
              properties,
              geometry: {type: 'Point', coordinates: [longitude, latitude - dy * step]}
            }))
          }
        }
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'labels',
          type: 'symbol',
          source: 'points',
          layout: {
            'text-field': ['get', 'name'],
            'text-font': [
              'match',
              ['get', 'font'],
              'bold',
              ['literal', ['Noto Sans Bold']],
              ['literal', ['Noto Sans Regular']]
            ],
            'text-size': 28,
            'text-allow-overlap': true
          },
          paint: {'text-color': ['get', 'color']}
        }
      ]
    });
  }, 120_000);

  test.each(Object.entries(CASES))('draw %s as MapLibre', async (_, {field, layout}) => {
    const reference = await loadReferenceStyle(SCENE.style);
    const style = {
      version: 8,
      glyphs: reference.glyphs,
      sources: {
        point: {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {},
            geometry: {type: 'Point', coordinates: SCENE.center}
          }
        }
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'label',
          type: 'symbol',
          source: 'point',
          layout: {
            'text-field': addSectionColors(field),
            'text-font': ['Noto Sans Regular'],
            'text-size': 28,
            ...layout
          }
        }
      ]
    };
    await expectSameInk(style);
  }, 120_000);
});
