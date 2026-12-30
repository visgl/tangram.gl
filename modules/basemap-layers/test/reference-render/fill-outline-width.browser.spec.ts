// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Checks that a fill's antialiasing outline is one device pixel across, at pixel ratios 1 and 2,
 * as MapLibre GL JS draws it with `gl.LINES`: one pixel in each column a horizontal or slanted
 * edge crosses, and in each row a vertical edge crosses. The fill is transparent and its outline
 * red, on black, so that only the outline lights pixels. The shape lies inside one tile: a
 * GeoJSON feature is drawn by every tile it reaches, and their copies can differ by a pixel where
 * an edge passes halfway between two pixel centers. The scene has no network data.
 *
 * It also checks that an edge exactly between two pixels draws on the one that MapLibre GL JS draws.
 */

import {expect, test} from 'vitest';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

/** The center of the z10 tile 512/512, just south east of (0, 0). */
const SCENE: ReferenceScene = {
  id: 'fill-outline-width-z10',
  style: 'ofm-positron',
  center: [180 / 1024, -180 / 1024],
  zoom: 10
};

/** Degrees per CSS pixel at the scene's zoom, near the equator. */
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** SCENE.zoom);

/** A position in CSS pixels from the viewport's center, x to the right and y down. */
function at(x: number, y: number): [number, number] {
  return [SCENE.center[0] + x * DEGREES_PER_PIXEL, SCENE.center[1] - y * DEGREES_PER_PIXEL];
}

/** The corners of the triangle, in CSS pixels, off the pixel grid at both ratios. */
const LEFT = -80.2;
const TOP = -60.3;
const RIGHT = 90.4;
const BOTTOM = 40.6;

/** The style with one polygon. */
const createStyle = (corners: [number, number][]) => ({
  version: 8,
  sources: {
    shapes: {
      type: 'geojson',
      tolerance: 0,
      data: {
        type: 'Feature',
        properties: {},
        geometry: {type: 'Polygon', coordinates: [[...corners, corners[0]]]}
      }
    }
  },
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'shape',
      type: 'fill',
      source: 'shapes',
      paint: {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#ff0000'}
    }
  ]
});

/** The style of the triangle. */
const STYLE = createStyle([at(LEFT, TOP), at(RIGHT, TOP), at(LEFT, BOTTOM)]);

/** The device pixels across each edge, sampled away from the corners. */
type EdgeCounts = {top: number[]; left: number[]; diagonal: number[]};

/** Counts the lit (red) device pixels across each edge of the triangle. */
function countAcrossEdges(pixels: Uint8ClampedArray, pixelRatio: number): EdgeCounts {
  const width = VIEWPORT.width * pixelRatio;
  const isLit = (x: number, y: number) => pixels[(y * width + x) * 4] > 40;
  /** A CSS position from the center to a device pixel index. */
  const toDevice = (value: number, size: number) => Math.floor((size / 2 + value) * pixelRatio);
  const window = 4 * pixelRatio;
  const counts: EdgeCounts = {top: [], left: [], diagonal: []};

  const topY = toDevice(TOP, VIEWPORT.height);
  for (let x = toDevice(LEFT + 20, VIEWPORT.width); x < toDevice(RIGHT - 60, VIEWPORT.width); x++) {
    let count = 0;
    for (let y = topY - window; y <= topY + window; y++) {
      count += Number(isLit(x, y));
    }
    counts.top.push(count);
  }

  const leftX = toDevice(LEFT, VIEWPORT.width);
  for (let y = toDevice(TOP + 20, VIEWPORT.height); y < toDevice(BOTTOM - 40, VIEWPORT.height); y++) {
    let count = 0;
    for (let x = leftX - window; x <= leftX + window; x++) {
      count += Number(isLit(x, y));
    }
    counts.left.push(count);
  }

  // The slanted edge, from the bottom left corner to the top right one, crosses more columns
  // than rows: one pixel per column.
  const slope = (TOP - BOTTOM) / (RIGHT - LEFT);
  for (let cssX = LEFT + 30; cssX < RIGHT - 30; cssX += 1 / pixelRatio) {
    const x = toDevice(cssX + 0.5 / pixelRatio, VIEWPORT.width);
    const lineY = toDevice(BOTTOM + slope * (cssX + 0.5 / pixelRatio - LEFT), VIEWPORT.height);
    let count = 0;
    for (let y = lineY - window; y <= lineY + window; y++) {
      count += Number(isLit(x, y));
    }
    counts.diagonal.push(count);
  }
  return counts;
}

/** The share of the samples with exactly one lit pixel. */
function shareOfOne(counts: number[]): number {
  return counts.filter(count => count === 1).length / counts.length;
}

test.each([1, 2])(
  "a fill's outline is one device pixel across at pixel ratio %i, as in MapLibre",
  async pixelRatio => {
    const reference = await renderMapLibre(structuredClone(STYLE), SCENE, {pixelRatio});
    const candidate = await renderBasemapLayer(structuredClone(STYLE), SCENE, {}, {pixelRatio});
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const referenceCounts = countAcrossEdges(reference.pixels, pixelRatio);
    const candidateCounts = countAcrossEdges(candidate.pixels, pixelRatio);
    for (const edge of ['top', 'left', 'diagonal'] as const) {
      expect(shareOfOne(referenceCounts[edge]), `MapLibre's ${edge} edge`).toBeGreaterThan(0.95);
      // Every sampled column or row: exactly one device pixel, never two.
      expect(candidateCounts[edge].every(count => count === 1), `${edge} edge`).toBe(true);
    }
    // Neither renderer's samples are empty: each edge spans tens of device pixels.
    expect(candidateCounts.diagonal.length).toBeGreaterThan(100 * pixelRatio);
  },
  120_000
);

test('an edge between two pixels draws on the same pixel as in MapLibre', async () => {
  const style = createStyle([at(-30, -30), at(30, -30), at(30, 30), at(-30, 30)]);
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  expect(candidate.problems).toEqual([]);
  let litCount = 0;
  const wrong: string[] = [];
  for (let index = 0; index < reference.pixels.length; index += 4) {
    const [expected, actual] = [reference.pixels[index], candidate.pixels[index]];
    litCount += Number(expected > 40);
    if (Math.abs(actual - expected) > 2) {
      const [x, y] = [(index / 4) % VIEWPORT.width, Math.floor(index / 4 / VIEWPORT.width)];
      wrong.push(`${x}, ${y}: ${actual}, expected ${expected}`);
    }
  }
  // Four edges of 60 pixels.
  expect(litCount).toBeGreaterThan(230);
  expect(wrong).toEqual([]);
}, 120_000);
