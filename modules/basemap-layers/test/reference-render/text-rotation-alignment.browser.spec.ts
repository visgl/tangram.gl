// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `text-rotation-alignment: map` at points draws text as MapLibre GL JS draws it on a turned,
 * tilted map: with map (or `auto`) pitch alignment flat in the map plane, along the map's east, and
 * with viewport pitch alignment upright on screen, turned to the map's east there. Each case draws
 * four labels from a GeoJSON source, white on black, at a bearing and pitch of 45 degrees, with both
 * renderers, and compares each label's place and direction on screen: the centroid and the main
 * axis of its drawn pixels. As a control, the same labels aligned to the viewport must point
 * another way. Sizes are not compared: MapLibre damps the perspective scale of pitched symbols
 * (`perspective_ratio`), which `BasemapLayer` does not do in a `MapView`, for any alignment. With
 * `VITE_TEXT_ALIGNMENT_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_TEXT_ALIGNMENT_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'text-rotation-alignment-europe-z3.3',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 3.3
};

const CAMERA = {bearing: 45, pitch: 45};

/** Four points around the middle of the view. */
const POINTS: [number, number][] = [
  [0, 50],
  [20, 50],
  [0, 40],
  [20, 40]
];

type AlignmentCase = {id: string; layout: Record<string, unknown>};

const CASES: AlignmentCase[] = [
  {id: 'map, auto pitch', layout: {'text-rotation-alignment': 'map'}},
  {
    id: 'map, viewport pitch',
    layout: {'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport'}
  },
  {
    id: 'map, auto pitch, text-rotate',
    layout: {'text-rotation-alignment': 'map', 'text-rotate': 30}
  }
];

/** The greatest distance, in pixels, between the centroids of a label in both renders. */
const MAX_CENTROID_DISTANCE = 4;
/** The greatest difference, in degrees, between the directions of a label in both renders. */
const MAX_ANGLE_DIFFERENCE = 2;

async function getStyle(layout: Record<string, unknown>): Promise<any> {
  const reference = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    glyphs: reference.glyphs,
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: POINTS.map(coordinates => ({
            type: 'Feature',
            geometry: {type: 'Point', coordinates},
            properties: {}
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
          'text-field': 'Aligned label',
          'text-font': ['Noto Sans Regular'],
          'text-size': 24,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': '#ffffff'}
      }
    ]
  };
}

/** A label as drawn: the centroid of its pixels and their main axis, counter-clockwise. */
type DrawnLabel = {x: number; y: number; angle: number; pixels: number};

/** Grid cell size, in pixels, that drawn pixels are grouped into labels by. */
const CELL = 8;

/**
 * The labels drawn (not black) in `pixels`: pixels in cells within two cells of each other belong
 * to one label. The labels are far apart, and the letters of one label close together.
 */
function getDrawnLabels(pixels: Uint8ClampedArray): DrawnLabel[] {
  const {width, height} = VIEWPORT;
  const columns = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const drawn = (index: number) => pixels[index] + pixels[index + 1] + pixels[index + 2] > 192;
  const cells = new Int32Array(columns * rows).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (drawn((y * width + x) * 4)) {
        cells[Math.floor(y / CELL) * columns + Math.floor(x / CELL)] = 0;
      }
    }
  }
  let count = 0;
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] !== 0) continue;
    count++;
    cells[start] = count;
    const stack = [start];
    while (stack.length) {
      const cell = stack.pop()!;
      const cx = cell % columns;
      const cy = Math.floor(cell / columns);
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          const next = ny * columns + nx;
          if (nx >= 0 && ny >= 0 && nx < columns && ny < rows && cells[next] === 0) {
            cells[next] = count;
            stack.push(next);
          }
        }
      }
    }
  }
  const sums = Array.from({length: count}, () => [0, 0, 0, 0, 0, 0]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (drawn((y * width + x) * 4)) {
        const sum = sums[cells[Math.floor(y / CELL) * columns + Math.floor(x / CELL)] - 1];
        sum[0]++;
        sum[1] += x;
        sum[2] += y;
        sum[3] += x * x;
        sum[4] += y * y;
        sum[5] += x * y;
      }
    }
  }
  return sums
    .filter(([n]) => n >= 50)
    .map(([n, sx, sy, sxx, syy, sxy]) => {
      const x = sx / n;
      const y = sy / n;
      const xx = sxx / n - x * x;
      const yy = syy / n - y * y;
      const xy = sxy / n - x * y;
      // Screen y points down: the main axis, counter-clockwise, is the negated angle.
      const angle = (-0.5 * Math.atan2(2 * xy, xx - yy) * 180) / Math.PI;
      return {x, y, angle, pixels: n};
    });
}

/**
 * For each of MapLibre's labels, the distance to the nearest label of `candidate` and the
 * difference between their directions, in degrees.
 */
function compareLabels(reference: DrawnLabel[], candidate: DrawnLabel[]) {
  return reference.map(label => {
    const nearest = candidate.reduce((best, other) =>
      Math.hypot(other.x - label.x, other.y - label.y) <
      Math.hypot(best.x - label.x, best.y - label.y)
        ? other
        : best
    );
    const turn = Math.abs(nearest.angle - label.angle) % 180;
    return {
      distance: Math.hypot(nearest.x - label.x, nearest.y - label.y),
      angle: Math.min(turn, 180 - turn)
    };
  });
}

describe('text-rotation-alignment at points', () => {
  test.each(CASES)('$id', async ({id, layout}) => {
    const style = await getStyle(layout);
    const reference = await renderMapLibre(structuredClone(style), SCENE, CAMERA);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, CAMERA);
    const viewportStyle = structuredClone(style);
    const viewportLayout = viewportStyle.layers[1].layout;
    viewportLayout['text-rotation-alignment'] = 'viewport';
    delete viewportLayout['text-pitch-alignment'];
    const control = await renderBasemapLayer(viewportStyle, SCENE, {}, CAMERA);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const labels = getDrawnLabels(reference.pixels);
    const candidateLabels = getDrawnLabels(candidate.pixels);
    const controlLabels = getDrawnLabels(control.pixels);
    const aligned = compareLabels(labels, candidateLabels);
    const upright = compareLabels(labels, controlLabels);
    if (OUTPUT) {
      await writeComparison(
        `text-rotation-alignment-${id}`,
        [reference.pixels, candidate.pixels, control.pixels],
        {labels, candidateLabels, controlLabels, aligned, upright}
      );
    }
    expect(labels).toHaveLength(POINTS.length);
    expect(candidateLabels).toHaveLength(POINTS.length);
    for (const {distance, angle} of aligned) {
      expect(distance, 'distance between the label centroids').toBeLessThan(MAX_CENTROID_DISTANCE);
      expect(angle, 'difference between the label directions').toBeLessThan(MAX_ANGLE_DIFFERENCE);
    }
    for (const {angle} of upright) {
      expect(angle, 'viewport-aligned labels point another way').toBeGreaterThan(10);
    }
  }, 120_000);
});
