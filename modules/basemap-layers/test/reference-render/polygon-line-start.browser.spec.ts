// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The dashes and the pattern of the outline of a polygon begin where MapLibre GL JS begins them: it
 * measures a ring from the vertex before its start, and on a globe from the last edge of a grid of
 * 1/512 of the world before it. Each case draws outlines on white with both renderers. As a control,
 * the same rings as closed lines, whose dashes begin with 0, must differ. With
 * `VITE_POLYGON_LINE_START_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_POLYGON_LINE_START_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

type Point = [x: number, y: number];

/** The position at a distance in pixels, at an integer zoom, from the center of a tile. */
function toLngLat([x, y]: Point, zoom: number): Point {
  const worldPixels = 512 * 2 ** zoom;
  const center = [(2 ** zoom / 2 + 0.5) * 512, (2 ** zoom / 2 - 1.5) * 512];
  return [
    ((center[0] + x) / worldPixels) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (center[1] + y)) / worldPixels))) * 180) / Math.PI
  ];
}

const RING: Point[] = [[0, 0], [100, 10], [90, 80], [15, 70], [0, 0]];
const HOLE: Point[] = [[30, 25], [30, 50], [70, 55], [65, 25], [30, 25]];

/** Polygons that run each way, two of them with a hole, and two over the edges of the tile. */
function getPolygons(zoom: number): Point[][][] {
  const move = (ring: Point[], x: number, y: number) =>
    ring.map(point => toLngLat([point[0] + x, point[1] + y], zoom));
  const back = (ring: Point[]) => ring.slice().reverse();
  return [
    [move(RING, -210, -190), move(HOLE, -210, -190)],
    [move(back(RING), -50, -190)],
    [move(RING, 110, -190)],
    [move(back(RING), -210, -50), move(back(HOLE), -210, -50)],
    [move(RING, -50, -50)],
    [move(back(RING), 110, -50)],
    [move(RING, -290, 90)],
    [move(back(RING), 0, 200)]
  ];
}

type StartCase = {
  title: string;
  zoom: number;
  isGlobe?: boolean;
  paint: Record<string, unknown>;
  /** The most of the drawn pixels that can differ. */
  limit: number;
};

// Measured on an Apple M5, for the outlines and the control: 8.9 and 26.5 %, 6.6 and 26.8 %, 0 and
// 53.5 %, 2.2 and 61.4 %, 8.6 and 52.3 %. The rest is at the corners: MapLibre cuts the ends of the
// dashes there at an angle, and divides the lines of a globe at another place of the join.

const DASHES = {'line-width': 5, 'line-dasharray': [3, 2]};
const PATTERN = {'line-width': 12, 'line-pattern': 'us-highway_3'};
const CASES: StartCase[] = [
  {title: 'dashes', zoom: 5, paint: DASHES, limit: 0.12},
  {title: 'dashes between two integer zooms', zoom: 5.4, paint: DASHES, limit: 0.1},
  {title: 'a pattern', zoom: 5, paint: PATTERN, limit: 0.05},
  {title: 'dashes on a globe', zoom: 4, isGlobe: true, paint: DASHES, limit: 0.06},
  {title: 'a pattern on a globe', zoom: 4, isGlobe: true, paint: PATTERN, limit: 0.15}
];

/** The share of the pixels that one of the renders draws on which are not the same in the other. */
function getDisagreement(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let drawn = 0;
  let different = 0;
  for (let index = 0; index < a.length; index += 4) {
    const channels = [index, index + 1, index + 2];
    if (channels.some(channel => Math.min(a[channel], b[channel]) < 223)) {
      drawn++;
      different += channels.some(channel => Math.abs(a[channel] - b[channel]) > 64) ? 1 : 0;
    }
  }
  return different / drawn;
}

test.each(CASES)('$title', async ({title, zoom, isGlobe, paint, limit}) => {
  const {sprite} = await loadReferenceStyle('ofm-liberty');
  const center = toLngLat([0, 0], Math.floor(zoom));
  const scene: ReferenceScene = {id: 'polygon-line-start', style: 'ofm-liberty', center, zoom};
  const polygons = getPolygons(Math.floor(zoom));
  const getStyle = (geometry: unknown): any => ({
    version: 8,
    sprite,
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    sources: {polygons: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'outlines', type: 'line', source: 'polygons', paint}
    ]
  });
  const render = async (style: any) => {
    if (isGlobe) {
      return await renderGlobe(style, {longitude: center[0], latitude: center[1], zoom});
    }
    const {pixels, problems} = await renderBasemapLayer(style, scene);
    expect(problems).toEqual([]);
    return pixels;
  };
  const style = getStyle({type: 'MultiPolygon', coordinates: polygons});
  const reference = await renderMapLibre(structuredClone(style), scene);
  expect(reference.problems).toEqual([]);
  const candidate = await render(style);
  const control = await render(getStyle({type: 'MultiLineString', coordinates: polygons.flat()}));

  const measured = {
    disagreement: getDisagreement(reference.pixels, candidate),
    control: getDisagreement(reference.pixels, control)
  };
  if (OUTPUT) {
    await writeComparison(`polygon-line-start-${title}`, [reference.pixels, candidate, control], measured);
  }
  expect(measured.disagreement).toBeLessThanOrEqual(limit);
  expect(measured.control, 'dashes that begin with 0').toBeGreaterThan(2 * measured.disagreement);
}, 120_000);
