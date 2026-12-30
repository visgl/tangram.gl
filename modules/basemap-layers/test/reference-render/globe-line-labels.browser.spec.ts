// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Labels along lines on a globe, measured against MapLibre GL JS. Each case draws one label with both
 * renderers, and compares its place, its shape and how much of the picture it covers. With
 * `VITE_GLOBE_LINE_LABELS_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GLOBE_LINE_LABELS_OUTPUT === '1';
const SIZE = VIEWPORT.width;

type View = {center: [number, number]; zoom?: number; pitch?: number; bearing?: number};
type LineLabelCase = {
  id: string;
  view: View;
  /** The default is an eastward line whose middle is at 45 degrees east, 30 degrees north. */
  line?: number[][];
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};

// All lines are inside one tile at zooms 0 to 2, so that a label is at the middle of its line.
const EASTWARD = [[5, 30], [85, 30]];
const WESTWARD = [[85, 30], [5, 30]];
const NORTHWARD = [[45, 4], [45, 64]];
const BENT = [[8, 6], [45, 50], [82, 6]];

/** Wide letters: the edge of the globe makes thin ones narrower than a pixel. */
const BOLD = {'text-halo-color': '#ff0000', 'text-halo-width': 2};

const CASES: LineLabelCase[] = [
  {id: 'in the middle of the view', view: {center: [40, 25]}},
  {id: 'near the edge of the globe', view: {center: [-15, 20]}},
  {id: 'over the edge of the globe', view: {center: [-32, 20]}, paint: BOLD},
  {
    id: 'with its middle behind the globe',
    view: {center: [-40, 20]},
    layout: {'text-field': 'Along a line behind the globe', 'text-size': 16},
    paint: BOLD
  },
  {id: 'near a pole', view: {center: [45, 40]}, line: [[5, 64], [85, 64]]},
  {id: 'to the north', view: {center: [-5, 20]}, line: NORTHWARD},
  {id: 'around a bend', view: {center: [20, 10]}, line: BENT, layout: {'text-max-angle': 180}},
  {id: 'turned around', view: {center: [0, 20]}, line: WESTWARD},
  {id: 'not kept upright', view: {center: [0, 20]}, line: WESTWARD, layout: {'text-keep-upright': false}},
  {id: 'on a turned globe', view: {center: [0, 20], bearing: 110}},
  {id: 'on a tilted globe', view: {center: [45, 10], zoom: 2.4, pitch: 50, bearing: -30}},
  {
    id: 'with an anchor, an offset and a letter spacing',
    view: {center: [0, 20], bearing: 30},
    layout: {
      'text-size': 16,
      'text-anchor': 'left',
      'text-offset': [1, -1.5],
      'text-letter-spacing': 0.2
    }
  },
  // Each line of the text fits on the line of the map, one after the other does not.
  {id: 'of two lines', view: {center: [0, 20]}, layout: {'text-field': 'Along a line\nof the globe'}},
  {id: 'of one letter', view: {center: [0, 20], bearing: 170}, layout: {'text-field': 'F'}},
  {
    id: 'with a halo',
    view: {center: [-15, 20]},
    paint: {
      'text-color': '#000000',
      'text-halo-color': '#ff0000',
      'text-halo-width': 3,
      'text-halo-blur': 1
    }
  }
];

async function getStyle({line = EASTWARD, layout, paint}: LineLabelCase): Promise<any> {
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    projection: {type: 'globe'},
    glyphs,
    sources: {
      line: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates: line}}
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'text',
        type: 'symbol',
        source: 'line',
        layout: {
          'symbol-placement': 'line-center',
          'text-field': 'Along a line',
          'text-font': ['Noto Sans Regular'],
          'text-size': 24,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': '#ff0000', ...paint}
      }
    ]
  };
}

/** How red a pixel is over white, from 0 to 1. */
function getRed(pixels: Uint8ClampedArray, index: number): number {
  return Math.max(0, pixels[index] - pixels[index + 1]) / 255;
}

/** The part of the red of two pictures that is in the same pixels, from 0 to 1. */
function getOverlap(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let [common, sum] = [0, 0];
  for (let index = 0; index < a.length; index += 4) {
    const [redA, redB] = [getRed(a, index), getRed(b, index)];
    common += Math.min(redA, redB);
    sum += redA + redB;
  }
  return (2 * common) / sum;
}

/**
 * How many pixels are red, their center, twice their standard deviation along the axes of the screen,
 * and their correlation.
 */
function measure(pixels: Uint8ClampedArray) {
  let [area, sx, sy, sxx, syy, sxy] = [0, 0, 0, 0, 0, 0];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const weight = getRed(pixels, (y * SIZE + x) * 4);
      area += weight;
      sx += weight * x;
      sy += weight * y;
      sxx += weight * x * x;
      syy += weight * y * y;
      sxy += weight * x * y;
    }
  }
  const [x, y] = [sx / area, sy / area];
  const [xx, yy, xy] = [sxx / area - x * x, syy / area - y * y, sxy / area - x * y];
  return {area, x, y, width: 2 * Math.sqrt(xx), height: 2 * Math.sqrt(yy), slope: xy / Math.sqrt(xx * yy)};
}

describe('labels along lines on a globe', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)('a label $id', async labelCase => {
    const {id, view} = labelCase;
    const {center, zoom = 1.7, pitch = 0, bearing = 0} = view;
    const scene: ReferenceScene = {id: 'globe-line-labels', style: 'ofm-positron', center, zoom};
    const style = await getStyle(labelCase);
    const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
    expect(reference.problems).toEqual([]);
    const [longitude, latitude] = center;
    const pixels = await renderGlobe(style, {longitude, latitude, zoom, pitch, bearing});
    const [expected, actual] = [measure(reference.pixels), measure(pixels)];
    const values = {expected, actual, overlap: getOverlap(reference.pixels, pixels)};
    if (OUTPUT) {
      await writeComparison(`globe-line-labels-${id}`, [reference.pixels, pixels], values);
    }
    const message = JSON.stringify(values);
    expect(expected.area, message).toBeGreaterThan(20);
    expect(Math.hypot(actual.x - expected.x, actual.y - expected.y), message).toBeLessThan(0.5);
    // deck.gl draws with multisampling, MapLibre GL JS without: at the horizon, a part of a pixel is
    // lighter.
    expect(Math.abs(actual.area / expected.area - 1), message).toBeLessThan(0.08);
    expect(Math.abs(actual.width - expected.width), message).toBeLessThan(0.5);
    expect(Math.abs(actual.height - expected.height), message).toBeLessThan(0.5);
    expect(actual.slope, message).toBeCloseTo(expected.slope, 1);
    // A label that reads the other way has the same values, but not the same pixels.
    expect(values.overlap, message).toBeGreaterThan(0.88);
  }, 120_000);
});
