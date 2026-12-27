// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-sort-key` orders a fill layer's features as MapLibre GL JS orders them: within a tile,
 * features with a higher key draw over those with a lower one. MapLibre sorts a fill bucket's
 * features by key before it builds the bucket, so the fills and their antialiasing outlines both
 * draw in key order.
 *
 * Each case draws three overlapping squares from one GeoJSON source, over black. Their order in the
 * data is the reverse of their keys' order, so each overlap stacks the other way without the key.
 * Pixels within a few pixels of a square's edge are not compared: there, the renderers' outlines
 * and edge rasterization differ whatever the order (see `fill-antialias.browser.spec.ts`). Of the
 * other pixels, one differs when the two renders' colors differ by more than `PIXEL_THRESHOLD`.
 * As a control, MapLibre without the sort key must differ from MapLibre with it on many pixels.
 *
 * With `VITE_FILL_SORT_KEY_OUTPUT=1`, each case's renders and the measured values are written to
 * `__output__/`.
 */

import {afterAll, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_FILL_SORT_KEY_OUTPUT === '1';

/** All squares lie in one zoom 10 tile. */
const SCENE: ReferenceScene = {
  id: 'fill-sort-key-z10',
  style: 'ofm-positron',
  center: [0.2, 0.2],
  zoom: 10
};

/** Degrees per pixel at the scene's zoom, near the equator. */
const DEGREES_PER_PIXEL = 360 / (512 * 2 ** SCENE.zoom);

/** A square of `size` pixels whose upper left corner is `[x, y]` pixels from the view's center. */
function square(color: string, key: number, x: number, y: number, size = 200) {
  const [cx, cy] = SCENE.center;
  const left = cx + x * DEGREES_PER_PIXEL;
  const right = cx + (x + size) * DEGREES_PER_PIXEL;
  const top = cy - y * DEGREES_PER_PIXEL;
  const bottom = cy - (y + size) * DEGREES_PER_PIXEL;
  return {
    type: 'Feature',
    properties: {color, key},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [left, top],
          [right, top],
          [right, bottom],
          [left, bottom],
          [left, top]
        ]
      ]
    }
  };
}

/** In data order red, green, blue, with keys 3, 2 and 1: MapLibre draws blue, green, red. */
const DATA = {
  type: 'FeatureCollection',
  features: [
    square('red', 3, -200, -200),
    square('green', 2, -100, -100),
    square('blue', 1, 0, 0)
  ]
};

const FILL_COLOR = [
  'match',
  ['get', 'color'],
  'red',
  'rgb(230, 40, 40)',
  'green',
  'rgb(40, 200, 60)',
  'rgb(50, 90, 240)'
];

type SortKeyCase = {
  id: string;
  /** The fill layer's paint, over `fill-color`. */
  paint: Record<string, unknown>;
};

const CASES: SortKeyCase[] = [
  // Opaque: MapLibre draws the fills in its opaque pass, and their outlines after.
  {id: 'opaque', paint: {}},
  // Translucent: MapLibre draws the fills and their outlines in its translucent pass.
  {id: 'translucent', paint: {'fill-opacity': 0.7}},
  // A white outline: all fills draw first, then all outlines, each in key order.
  {id: 'outline color', paint: {'fill-outline-color': '#ffffff'}}
];

/** The most share of the compared pixels that may differ from MapLibre. */
const MAX_DIFFERING = 0.001;

/** The least share of the compared pixels the control differs on. */
const MIN_CONTROL_DIFFERING = 0.05;

/** The least summed channel difference that counts a pixel as different. */
const PIXEL_THRESHOLD = 48;

function getStyle({paint}: SortKeyCase, sortKey = true): any {
  return {
    version: 8,
    sources: {areas: {type: 'geojson', data: structuredClone(DATA)}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'areas',
        type: 'fill',
        source: 'areas',
        ...(sortKey ? {layout: {'fill-sort-key': ['get', 'key']}} : {}),
        paint: {'fill-color': FILL_COLOR, ...paint}
      }
    ]
  };
}

/** The squares' edges, in pixels from the viewport's left and top sides. */
const EDGES = [-200, -100, 0, 100, 200, 300].map(offset => VIEWPORT.width / 2 + offset);

/** The pixels on each side of an edge that are not compared. */
const EDGE_MARGIN = 3;

function isNearEdge(x: number, y: number): boolean {
  return EDGES.some(edge => Math.abs(x + 0.5 - edge) <= EDGE_MARGIN || Math.abs(y + 0.5 - edge) <= EDGE_MARGIN);
}

/**
 * Of the pixels away from the squares' edges, how many there are, and the share whose colors
 * differ by more than `PIXEL_THRESHOLD`.
 */
function compare(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let differing = 0;
  let compared = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const pixel = index / 4;
    if (isNearEdge(pixel % VIEWPORT.width, Math.floor(pixel / VIEWPORT.width))) {
      continue;
    }
    compared++;
    const difference =
      Math.abs(reference[index] - candidate[index]) +
      Math.abs(reference[index + 1] - candidate[index + 1]) +
      Math.abs(reference[index + 2] - candidate[index + 2]);
    if (difference > PIXEL_THRESHOLD) {
      differing++;
    }
  }
  return {compared, differing, differingShare: differing / Math.max(compared, 1)};
}

async function writeRender(name: string, pixels: Uint8ClampedArray) {
  const {width, height} = VIEWPORT;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas
    .getContext('2d')!
    .putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0);
  await commands.writeFile(
    `modules/basemap-layers/test/reference-render/__output__/fill-sort-key-${name}.png`,
    canvas.toDataURL('image/png').split(',')[1],
    'base64'
  );
}

const measured: Record<string, unknown> = {};

describe('fill-sort-key', () => {
  test.each(CASES)('$id', async sortKeyCase => {
    const style = getStyle(sortKeyCase);
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    const control = await renderMapLibre(getStyle(sortKeyCase, false), SCENE);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
    const name = sortKeyCase.id.replace(/[^a-z0-9]+/gi, '-').toLowerCase();
    if (OUTPUT) {
      await writeRender(`${name}-maplibre`, reference.pixels);
      await writeRender(`${name}-control`, control.pixels);
      await writeRender(`${name}-basemap`, candidate.pixels);
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const controlComparison = compare(reference.pixels, control.pixels);
    const comparison = compare(reference.pixels, candidate.pixels);
    measured[sortKeyCase.id] = {control: controlComparison, basemap: comparison};
    expect(comparison.compared, 'pixels compared').toBeGreaterThan(200_000);
    expect(
      controlComparison.differingShare,
      'share MapLibre changes without the sort key (the scene shows the order)'
    ).toBeGreaterThanOrEqual(MIN_CONTROL_DIFFERING);
    expect(comparison.differingShare, 'share of pixels unlike MapLibre').toBeLessThanOrEqual(
      MAX_DIFFERING
    );
  }, 120_000);

  afterAll(async () => {
    if (OUTPUT) {
      await commands.writeFile(
        'modules/basemap-layers/test/reference-render/__output__/fill-sort-key.json',
        `${JSON.stringify(measured, null, 2)}\n`
      );
    }
  });
});
