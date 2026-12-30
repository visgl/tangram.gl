// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Compares labels with empty lines, and labels of several lines along a line of the map, with
// MapLibre GL JS: the place and the area of their ink.

import {describe, expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES, VIEWPORT} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
/** The most an edge of the ink may lie from MapLibre's, in pixels. */
const EDGE_TOLERANCE = 1;
/** The most the area of the ink may differ from MapLibre's. */
const AREA_TOLERANCE = 0.02;

/** A label at a place, in pixels from the center of the scene. */
type Label = {name: string; at: [number, number]};

const CENTER: Label[] = [{name: 'Hamburg', at: [0, 0]}];
/** A line with a bend at the center of the scene. */
const BEND: [number, number][] = [
  [-150, -60],
  [0, 0],
  [150, -60]
];

type Case = {
  field: unknown;
  layout?: Record<string, unknown>;
  labels?: Label[];
  /** The line that the label is along, in pixels from the center of the scene. */
  line?: [number, number][];
};

const CASES: Record<string, Case> = {
  'an empty first line': {field: ['concat', ['get', 'missing'], '\n', ['get', 'name']]},
  'an empty first line of tokens': {field: '{missing}\r\n{name}'},
  'an empty last line': {field: '{name}\n \n', layout: {'text-anchor': 'bottom'}},
  'a line break at the end': {field: '{name}\n'},
  'an empty line between two lines': {
    field: '{name}\n\nMoin',
    layout: {'text-anchor': 'top-left', 'text-justify': 'right', 'text-line-height': 1.5}
  },
  'an empty first line at a variable anchor': {
    field: '\n{name}',
    layout: {'text-variable-anchor': ['top'], 'text-radial-offset': 0.5}
  },
  'empty lines of formatted text': {field: ['format', '\nHamburg', {}, '\n\nMoin', {}]},
  'an empty first line of right-to-left text': {field: ['literal', '\nשלום']},
  'a label that the empty line of another hides': {
    field: ['concat', '\n', ['get', 'name']],
    labels: [
      {name: 'Hamburg', at: [0, 0]},
      {name: 'Moin', at: [0, -36]},
      {name: 'Hafen', at: [0, -100]}
    ]
  },
  // The spaces have a width when the text is wrapped, but no room in its lines.
  'text that starts with spaces': {
    field: ['literal', '      Hamburg Hafen'],
    layout: {'text-max-width': 8}
  },
  'an empty first line along a line': {field: ['literal', '\nHamburg'], line: BEND},
  'two lines of text along a line': {
    field: ['literal', 'Ham\nburger'],
    layout: {'text-anchor': 'bottom-left', 'text-letter-spacing': 0.1},
    line: BEND
  },
  'two lines of formatted text along a line that turns': {
    field: ['format', 'Ham\r', {}, 'burger', {'font-scale': 0.8}],
    line: [...BEND].reverse()
  }
};

/** The bounds and the area of the ink. */
function getInk(pixels: Uint8ClampedArray): {bounds: number[]; area: number} {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  let area = 0;
  for (let i = 0; i < pixels.length / 4; i++) {
    const value = pixels[i * 4] / 255;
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
}

/** The position of a place that is given in pixels from the center of the scene. */
function toPosition([x, y]: [number, number]): [number, number] {
  const [longitude, latitude] = SCENE.center;
  const step = 360 / (512 * 2 ** SCENE.zoom);
  return [longitude + x * step, latitude - y * step * Math.cos((latitude * Math.PI) / 180)];
}

describe('empty lines of labels', () => {
  test.each(Object.entries(CASES))('draw %s as MapLibre', async (_, {
    field,
    layout,
    labels = CENTER,
    line
  }) => {
    const {glyphs} = await loadReferenceStyle(SCENE.style);
    const features = line
      ? [
          {
            type: 'Feature',
            properties: {},
            geometry: {type: 'LineString', coordinates: line.map(toPosition)}
          }
        ]
      : labels.map(({name, at}, order) => ({
          type: 'Feature',
          properties: {name, order},
          geometry: {type: 'Point', coordinates: toPosition(at)}
        }));
    const style = {
      version: 8,
      glyphs,
      sources: {places: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'labels',
          type: 'symbol',
          source: 'places',
          layout: {
            'symbol-placement': line ? 'line-center' : 'point',
            'symbol-sort-key': ['coalesce', ['get', 'order'], 0],
            'text-field': field,
            'text-font': ['Noto Sans Regular'],
            'text-size': 28,
            ...layout
          },
          paint: {'text-color': '#ffffff'}
        }
      ]
    };
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
    const maplibre = await renderMapLibre(structuredClone(style), SCENE);
    expect(candidate.problems).toEqual([]);
    const measured = getInk(candidate.pixels);
    const expected = getInk(maplibre.pixels);
    expect(expected.area).toBeGreaterThan(100);
    expected.bounds.forEach((edge, i) => {
      expect(Math.abs(measured.bounds[i] - edge)).toBeLessThanOrEqual(EDGE_TOLERANCE);
    });
    expect(Math.abs(measured.area / expected.area - 1)).toBeLessThan(AREA_TOLERANCE);
  }, 120_000);
});
