// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

/**
 * The edges of lines in a tilted view, against MapLibre GL JS. It widens a line by half a pixel at
 * each edge on the ground, and not on the screen. Its fade is shorter than a pixel in the distance.
 * With other edges, a road far away is too strong or too faint.
 */

const PITCH = 60;
/** At this zoom, the horizon of a globe is not in the frame. */
const ZOOM = 9;
const SCENE = {id: 'line-pitch', style: 'ofm-positron', center: [0, 0], zoom: ZOOM} as ReferenceScene;
/**
 * How far the lines are north of the center of the view, in pixels on the ground. No line is on the
 * edge of a tile, at 0 and 512: on a globe, MapLibre draws it for both tiles.
 */
const DISTANCES = [420, 200, 40, -70];

const DEGREES_PER_PIXEL = 360 / (512 * 2 ** ZOOM);
/** Lines from west to east. Their slope puts their edges at each part of a pixel. */
const DISTANT_LINES = DISTANCES.map(y =>
  [[-600, y - 12], [600, y + 12]].map(point => point.map(value => value * DEGREES_PER_PIXEL))
);

/** A black map with white lines. */
function getStyle(paint: Record<string, unknown>, isGlobe = false, lines = DISTANT_LINES): any {
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    sources: {
      lines: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'MultiLineString', coordinates: lines}}
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {id: 'lines', type: 'line', source: 'lines', paint: {'line-color': '#ffffff', ...paint}}
    ]
  };
}

/** How many pixels each line covers in a column of the frame, from the top. */
function getCoverages(pixels: Uint8ClampedArray): number[] {
  const {width, height} = VIEWPORT;
  const [first, last] = [width / 4, (3 * width) / 4];
  const coverages = [0];
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = first; x < last; x++) row += pixels[4 * (y * width + x)] / 255 / (last - first);
    // Black rows are between the lines.
    if (row > 0) coverages[coverages.length - 1] += row;
    else if (coverages.at(-1)) coverages.push(0);
  }
  return coverages.filter(Boolean);
}

const LINES: [name: string, paint: Record<string, unknown>][] = [
  ['a thin line', {'line-width': 2}],
  ['a line', {'line-width': 6}],
  ['a blurred line', {'line-width': 6, 'line-blur': 3}],
  ['a dashed line', {'line-width': 6, 'line-dasharray': [2, 2]}],
  ['an offset', {'line-width': 6, 'line-offset': 6}],
  ['a gap', {'line-width': 2, 'line-gap-width': 6}]
];

const renderGlobe = createGlobeRenderer();

describe('the edges of lines at a pitch of 60 degrees', () => {
  test.each(LINES)('%s on a map', async (_name, paint) => {
    const reference = await renderMapLibre(getStyle(paint), SCENE, {pitch: PITCH});
    const candidate = await renderBasemapLayer(getStyle(paint), SCENE, {}, {pitch: PITCH});
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    expectSameCoverages(candidate.pixels, reference.pixels);
  }, 300_000);

  test.each([LINES[1], LINES[4]])('%s on a globe', async (_name, paint) => {
    const reference = await renderMapLibre(getStyle(paint, true), SCENE, {pitch: PITCH});
    const candidate = await renderGlobe(getStyle(paint, true), {longitude: 0, latitude: 0, zoom: ZOOM, pitch: PITCH});
    expect(reference.problems).toEqual([]);
    expectSameCoverages(candidate, reference.pixels);
  }, 300_000);
});

test('a line near the horizon of a globe', async () => {
  const camera = {longitude: 0, latitude: 0, zoom: 1};
  const meridian = Array.from({length: 31}, (_, index) => [65, 2 * index - 30]);
  const style = getStyle({'line-width': 6, 'line-color': '#ff0000'}, true, [meridian]);
  /** How many pixels the line covers in a row. The globe is black, and the page around it is white. */
  const getCoverage = (pixels: Uint8ClampedArray) => {
    const [first, last] = [VIEWPORT.height / 2 - 40, VIEWPORT.height / 2 + 40];
    let sum = 0;
    for (let index = 4 * first * VIEWPORT.width; index < 4 * last * VIEWPORT.width; index += 4) {
      sum += (pixels[index] - pixels[index + 1]) / 255 / (last - first);
    }
    return sum;
  };
  const reference = await renderMapLibre(style, {...SCENE, zoom: camera.zoom});
  const candidate = await renderGlobe(style, camera);
  expect(reference.problems).toEqual([]);
  expect(getCoverage(reference.pixels)).toBeGreaterThan(0.9);
  expect(Math.abs(getCoverage(candidate) - getCoverage(reference.pixels))).toBeLessThan(0.1);
}, 300_000);

function expectSameCoverages(candidate: Uint8ClampedArray, reference: Uint8ClampedArray): void {
  const expected = getCoverages(reference);
  const actual = getCoverages(candidate);
  expect(expected).toHaveLength(DISTANCES.length);
  expect(actual).toHaveLength(DISTANCES.length);
  const differences = actual.map((coverage, index) => Math.abs(coverage - expected[index]));
  expect(Math.max(...differences), `${actual} and ${expected} pixels`).toBeLessThan(0.05);
}
