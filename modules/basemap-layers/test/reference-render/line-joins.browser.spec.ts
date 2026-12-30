// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `line-gradient` and `line-pattern` at the joins of a line, as MapLibre GL JS draws them: the
 * colors go on from one segment to the next along the line of the join, and MapLibre's triangles
 * bend them between the joins. Each case draws a line with one corner with both renderers, and
 * counts the pixels that both draw in another color, and the pixels that only one of them draws.
 */

import {expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const ZOOM = 5;
const WORLD_PIXELS = 512 * 2 ** ZOOM;
/** The center of a tile, in pixels from the world's northwest corner. */
const CENTER = [16.5 * 512, 11.5 * 512];
/**
 * The length of each of the two segments, in pixels. MapLibre cuts the distance along a line to 1/8
 * of a pixel. After this length, it does not cut much at the turns of these tests.
 */
const SEGMENT = 113.04;

/** The longitude and latitude of a position in pixels east and south of the view's center. */
function toLongitudeLatitude([x, y]: number[]): [number, number] {
  const mercator = Math.PI * (1 - (2 * (CENTER[1] + y)) / WORLD_PIXELS);
  return [
    ((CENTER[0] + x) / WORLD_PIXELS) * 360 - 180,
    (Math.atan(Math.sinh(mercator)) * 180) / Math.PI
  ];
}

const SCENE: ReferenceScene = {
  id: 'line-joins-z5',
  style: 'ofm-liberty',
  center: toLongitudeLatitude([0, 0]),
  zoom: ZOOM
};

/** A style with a line that turns to the right at the center of the view, by `turn` degrees. */
async function getStyle(turn: number, join: string, paint: Record<string, unknown>): Promise<any> {
  const half = ((180 - turn) / 2) * (Math.PI / 180);
  const side = [SEGMENT * Math.sin(half), SEGMENT * Math.cos(half)];
  const {sprite} = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    sprite,
    sources: {
      line: {
        type: 'geojson',
        // Not for a pattern: MapLibre would fit its repeats to the length of the whole line.
        lineMetrics: 'line-gradient' in paint,
        data: {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'LineString',
            coordinates: [[-side[0], side[1]], [0, 0], side].map(toLongitudeLatitude)
          }
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {id: 'line', type: 'line', source: 'line', layout: {'line-join': join}, paint}
    ]
  };
}

/**
 * Draws a line with both renderers. `colors` counts the pixels that both draw whose summed RGB
 * difference is more than 96, and `outline` the pixels that only one of them draws, each as a share
 * of the pixels that both draw.
 */
async function compareLines(style: any): Promise<{colors: number; outline: number}> {
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);
  let drawn = 0;
  let different = 0;
  let alone = 0;
  for (let index = 0; index < reference.pixels.length; index += 4) {
    const [a, b] = [reference.pixels, candidate.pixels].map(pixels => pixels.subarray(index, index + 3));
    const [darker, lighter] = [Math.max(...a), Math.max(...b)].sort((one, other) => one - other);
    if (darker > 96) {
      drawn++;
      different += Number(a.reduce((sum, value, channel) => sum + Math.abs(value - b[channel]), 0) > 96);
    } else {
      // Not the pixels at the edges, which the renderers antialias in their own way.
      alone += Number(darker < 64 && lighter > 160);
    }
  }
  expect(drawn).toBeGreaterThan(1500);
  return {colors: different / drawn, outline: alone / drawn};
}

const TURNS = [30, 60, 90];
/** The largest share of pixels in another color. Without the lines of the joins it is 0.006 to 0.1. */
const MAX_COLORS = 0.005;
/** The largest share of pixels that only one renderer draws. */
const MAX_OUTLINE = 0.001;

/** Expect both renderers to draw the line of a style in the same place and in the same colors. */
async function expectSameLine(style: any, name: string, maxColors = MAX_COLORS): Promise<void> {
  const {colors, outline} = await compareLines(style);
  expect.soft(colors, `${name}: colors`).toBeLessThan(maxColors);
  expect.soft(outline, `${name}: outline`).toBeLessThan(MAX_OUTLINE);
}

test.each(['miter', 'round', 'bevel'])('line-gradient at a %s join', async join => {
  for (const turn of TURNS) {
    // The colors change 10 pixels before the corner, or 2 after it.
    for (const progress of [0.456, 0.51]) {
      const style = await getStyle(turn, join, {
        'line-width': 20,
        'line-gradient': ['step', ['line-progress'], '#ff0000', progress, '#0000ff']
      });
      await expectSameLine(style, `${turn} degrees, ${progress}`);
    }
  }
}, 120_000);

test.each(['miter', 'round', 'bevel'])('line-gradient at a %s join of a line with an offset', async join => {
  for (const offset of [9, -9]) {
    for (const turn of TURNS) {
      const style = await getStyle(turn, join, {
        'line-width': 12,
        'line-offset': offset,
        'line-gradient': ['step', ['line-progress'], '#ff0000', 0.51, '#0000ff']
      });
      await expectSameLine(style, `offset ${offset}, ${turn} degrees`);
    }
  }
}, 120_000);

/**
 * Lines with a gap: the two lines about as wide as the gap, and thin lines around a wide gap. Where
 * the inner corner of a join is more than 15 pixels along the line from its vertex, MapLibre's
 * triangles overlap, and its lines have spikes there.
 */
const GAPS = [
  {'line-width': 6, 'line-gap-width': 8},
  {'line-width': 4, 'line-gap-width': 20}
];

test.each(['miter', 'round', 'bevel'])('line-gradient at a %s join of a line with a gap', async join => {
  for (const gap of GAPS) {
    for (const turn of TURNS) {
      const style = await getStyle(turn, join, {
        ...gap,
        'line-gradient': ['step', ['line-progress'], '#ff0000', 0.51, '#0000ff']
      });
      // The pixels along the join are a larger share of a line with a gap.
      await expectSameLine(style, `gap ${gap['line-gap-width']}, ${turn} degrees`, 0.007);
    }
  }
}, 120_000);

test.each(['miter', 'round', 'bevel'])('a %s join of a line with a gap and an offset', async join => {
  for (const offset of [9, -9]) {
    for (const turn of [30, 60]) {
      const style = await getStyle(turn, join, {
        ...GAPS[1], 'line-offset': offset, 'line-color': '#ff0000'
      });
      await expectSameLine(style, `offset ${offset}, ${turn} degrees`);
    }
  }
}, 120_000);

test.each(['miter', 'round'])('line-pattern at a %s join', async join => {
  for (const turn of TURNS) {
    const style = await getStyle(turn, join, {'line-width': 14, 'line-pattern': 'road_4'});
    await expectSameLine(style, `${turn} degrees`);
  }
}, 120_000);

test.each(['miter', 'round'])('line-pattern at a %s join of a line with a gap', async join => {
  for (const turn of TURNS) {
    const style = await getStyle(turn, join, {...GAPS[0], 'line-pattern': 'road_4'});
    // MapLibre stretches the image across the gap and both lines. With the image across each of the
    // lines, half of the pixels have another color.
    await expectSameLine(style, `${turn} degrees`, 0.015);
  }
}, 120_000);

/**
 * A round join of a shorter miter than `line-round-limit` is that miter, with the `line-miter-limit`
 * of the line. With these limits, the join is a miter, a bevel and a round join at these turns.
 */
const LIMITS = {'line-round-limit': 1.3, 'line-miter-limit': 1.2};
const LIMIT_TURNS = [60, 75, 90];
const GRADIENT = {'line-gradient': ['step', ['line-progress'], '#ff0000', 0.51, '#0000ff']};

test.each([
  ['a color', {'line-width': 20, 'line-color': '#ff0000'}, MAX_COLORS],
  ['a color and an offset', {'line-width': 12, 'line-offset': 9, 'line-color': '#ff0000'}, MAX_COLORS],
  ['a color and a gap', {...GAPS[1], 'line-color': '#ff0000'}, MAX_COLORS],
  ['a gradient', {'line-width': 20, ...GRADIENT}, MAX_COLORS],
  ['a gradient and an offset', {'line-width': 12, 'line-offset': -9, ...GRADIENT}, MAX_COLORS],
  ['a gradient and a gap', {...GAPS[0], ...GRADIENT}, 0.007],
  // Not the bevel: with `line-join: bevel` too, a few pixels of a pattern line are not MapLibre's.
  ['a pattern', {'line-width': 14, 'line-pattern': 'road_4'}, MAX_COLORS, [60, 90]]
])('line-round-limit of a line with %s', async (_name, paint, maxColors, turns = LIMIT_TURNS) => {
  for (const turn of turns) {
    const style = await getStyle(turn, 'round', paint);
    Object.assign(style.layers[1].layout, LIMITS);
    await expectSameLine(style, `${turn} degrees`, maxColors);
  }
}, 120_000);
