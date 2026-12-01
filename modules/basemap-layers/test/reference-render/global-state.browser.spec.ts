// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `["global-state", ...]` draws as MapLibre GL JS draws it after `setGlobalStateProperty`.
 *
 * A GeoJSON source of squares, lines and points is drawn by a style whose filter, paint and
 * layout read the global state. Its `state` gives the defaults. MapLibre sets some values with
 * `setGlobalStateProperty`, and `BasemapLayer` gets the same values in its `globalState` prop. The
 * pixels either renderer draws on are compared. With `VITE_GLOBAL_STATE_OUTPUT=1`, a comparison
 * image and the measured values are written to `__output__/`.
 */

import * as maplibregl from 'maplibre-gl';
import {afterAll, describe, expect, test} from 'vitest';
import {commands} from 'vitest/browser';
import {renderBasemapLayer} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GLOBAL_STATE_OUTPUT === '1';
const OUTPUT_DIR = 'modules/basemap-layers/test/reference-render/__output__';

const SCENE: ReferenceScene = {
  id: 'global-state-z4',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 4
};

/** As in the GeoJSON source comparison: summed RGB difference of the median drawn pixel. */
const MEDIAN_PIXEL_TOLERANCE = 6;
/** The most the mean color of the drawn pixels may differ from MapLibre's, per channel (0-255). */
const MEAN_TOLERANCE = 8;
/** The least share of the pixels either renderer draws on that both draw on. */
const MIN_OVERLAP = 0.95;

const square = (lng: number, lat: number) => [
  [
    [lng, lat],
    [lng + 4, lat],
    [lng + 4, lat + 3],
    [lng, lat + 3],
    [lng, lat]
  ]
];

/** Squares, lines and points; the second square is in group `b`. */
const DATA = {
  type: 'FeatureCollection',
  features: [
    ...[0, 1, 2].map(index => ({
      type: 'Feature',
      id: index + 1,
      properties: {kind: 'area', group: index === 1 ? 'b' : 'a'},
      geometry: {type: 'Polygon', coordinates: square(-2 + index * 6, 48)}
    })),
    ...[0, 1, 2].map(index => ({
      type: 'Feature',
      id: index + 4,
      properties: {kind: 'route'},
      geometry: {
        type: 'LineString',
        coordinates: [
          [-4, 45 - index * 2],
          [24, 45 - index * 2]
        ]
      }
    })),
    ...[0, 1, 2].map(index => ({
      type: 'Feature',
      id: index + 7,
      properties: {kind: 'stop'},
      geometry: {type: 'Point', coordinates: [0 + index * 8, 38]}
    }))
  ]
};

/** The values that MapLibre sets with `setGlobalStateProperty`, and `globalState` gives. */
const GLOBAL_STATE = {group: 'b', routeColor: '#ffff00', routeWidth: 10, stops: 'none'};

const STYLE = {
  version: 8,
  state: {
    group: {default: 'a'},
    routeColor: {default: '#808080'},
    routeWidth: {default: 4},
    stopColor: {default: '#ff00ff'},
    stops: {default: 'visible'}
  },
  sources: {shapes: {type: 'geojson', data: DATA}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
    {
      id: 'areas',
      type: 'fill',
      source: 'shapes',
      filter: [
        'all',
        ['==', ['get', 'kind'], 'area'],
        ['==', ['get', 'group'], ['global-state', 'group']]
      ],
      paint: {'fill-color': '#ff6600', 'fill-antialias': false}
    },
    {
      id: 'routes',
      type: 'line',
      source: 'shapes',
      filter: ['==', ['get', 'kind'], 'route'],
      paint: {
        'line-color': ['to-color', ['global-state', 'routeColor']],
        'line-width': ['global-state', 'routeWidth']
      }
    },
    {
      // Drawn with the default color of the state.
      id: 'stop-halos',
      type: 'circle',
      source: 'shapes',
      filter: ['==', ['get', 'kind'], 'stop'],
      paint: {'circle-color': ['to-color', ['global-state', 'stopColor']], 'circle-radius': 16}
    },
    {
      // Hidden by the global state.
      id: 'stops',
      type: 'circle',
      source: 'shapes',
      filter: ['==', ['get', 'kind'], 'stop'],
      layout: {visibility: ['global-state', 'stops']},
      paint: {'circle-color': '#40d070', 'circle-radius': 8}
    }
  ]
};

/** Renders the style with MapLibre GL JS, with the values of `GLOBAL_STATE` set. */
async function renderMapLibreWithState(style: any): Promise<Uint8ClampedArray> {
  const container = document.createElement('div');
  container.style.cssText = `position: absolute; left: 0; top: 0; width: ${VIEWPORT.width}px; height: ${VIEWPORT.height}px;`;
  document.body.append(container);
  const map = new maplibregl.Map({
    container,
    style,
    center: SCENE.center,
    zoom: SCENE.zoom,
    pixelRatio: 1,
    fadeDuration: 0,
    interactive: false,
    attributionControl: false,
    canvasContextAttributes: {preserveDrawingBuffer: true}
  });
  try {
    await new Promise(resolve => map.once('load', resolve));
    for (const [name, value] of Object.entries(GLOBAL_STATE)) {
      map.setGlobalStateProperty(name, value);
    }
    map.triggerRepaint();
    await new Promise(resolve => map.once('idle', resolve));
    const canvas = document.createElement('canvas');
    canvas.width = VIEWPORT.width;
    canvas.height = VIEWPORT.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(map.getCanvas(), 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  } finally {
    map.remove();
    container.remove();
  }
}

/**
 * Over the pixels that are not black in either render: the share both draw on, the mean RGB each
 * draws, and the median of the pixels' summed RGB differences.
 */
function compareDrawnPixels(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  const sums = [0, 0, 0, 0, 0, 0];
  const counts = [0, 0];
  const differences: number[] = [];
  let both = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const drawn = (pixels: Uint8ClampedArray) =>
      pixels[index] + pixels[index + 1] + pixels[index + 2] > 24;
    const inReference = drawn(reference);
    const inCandidate = drawn(candidate);
    if (!inReference && !inCandidate) {
      continue;
    }
    let difference = 0;
    for (let channel = 0; channel < 3; channel++) {
      if (inReference) sums[channel] += reference[index + channel];
      if (inCandidate) sums[channel + 3] += candidate[index + channel];
      difference += Math.abs(reference[index + channel] - candidate[index + channel]);
    }
    if (inReference) counts[0]++;
    if (inCandidate) counts[1]++;
    if (inReference && inCandidate) both++;
    differences.push(difference);
  }
  differences.sort((a, b) => a - b);
  return {
    referenceDrawn: counts[0],
    candidateDrawn: counts[1],
    overlap: both / Math.max(differences.length, 1),
    reference: sums.slice(0, 3).map(sum => sum / Math.max(counts[0], 1)),
    candidate: sums.slice(3).map(sum => sum / Math.max(counts[1], 1)),
    medianDifference: differences[Math.floor(differences.length / 2)] ?? 0
  };
}

/** The pixels of a color. */
function countColor(pixels: Uint8ClampedArray, [r, g, b]: number[]): number {
  let count = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (
      Math.abs(pixels[index] - r) < 16 &&
      Math.abs(pixels[index + 1] - g) < 16 &&
      Math.abs(pixels[index + 2] - b) < 16
    ) {
      count++;
    }
  }
  return count;
}

/** The colors of the areas, the routes and the stop halos; the stops are hidden. */
const COLORS = {area: [255, 102, 0], route: [255, 255, 0], stop: [255, 0, 255]};
const HIDDEN_COLOR = [64, 208, 112];

const measured: Record<string, unknown> = {};

describe('global-state', () => {
  test('draws as MapLibre GL JS does after setGlobalStateProperty', async () => {
    const reference = await renderMapLibreWithState(structuredClone(STYLE));
    const candidate = await renderBasemapLayer(structuredClone(STYLE), SCENE, {
      globalState: GLOBAL_STATE
    });
    if (OUTPUT) {
      const {width, height} = VIEWPORT;
      const canvas = document.createElement('canvas');
      canvas.width = width * 2;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      context.putImageData(new ImageData(new Uint8ClampedArray(reference), width, height), 0, 0);
      context.putImageData(
        new ImageData(new Uint8ClampedArray(candidate.pixels), width, height),
        width,
        0
      );
      await commands.writeFile(
        `${OUTPUT_DIR}/global-state.png`,
        canvas.toDataURL('image/png').split(',')[1],
        'base64'
      );
    }
    expect(candidate.problems).toEqual([]);

    const comparison = compareDrawnPixels(reference, candidate.pixels);
    const colorPixels = Object.fromEntries(
      Object.entries(COLORS).map(([kind, color]) => [
        kind,
        {maplibre: countColor(reference, color), basemap: countColor(candidate.pixels, color)}
      ])
    );
    measured.comparison = comparison;
    measured.colorPixels = colorPixels;
    for (const [kind, {maplibre, basemap}] of Object.entries(colorPixels)) {
      expect(maplibre, `${kind} pixels MapLibre draws`).toBeGreaterThan(200);
      expect(Math.abs(basemap - maplibre) / maplibre, `${kind} pixels`).toBeLessThan(0.1);
    }
    expect(countColor(reference, HIDDEN_COLOR), 'hidden stops (MapLibre)').toBe(0);
    expect(countColor(candidate.pixels, HIDDEN_COLOR), 'hidden stops').toBe(0);
    expect(comparison.overlap, 'share of drawn pixels both draw').toBeGreaterThanOrEqual(
      MIN_OVERLAP
    );
    for (let channel = 0; channel < 3; channel++) {
      const offset = Math.abs(comparison.candidate[channel] - comparison.reference[channel]);
      expect(offset, `mean ${'RGB'[channel]} offset from MapLibre`).toBeLessThanOrEqual(
        MEAN_TOLERANCE
      );
    }
    expect(
      comparison.medianDifference,
      'median pixel difference from MapLibre'
    ).toBeLessThanOrEqual(MEDIAN_PIXEL_TOLERANCE);
  }, 120_000);

  afterAll(async () => {
    if (OUTPUT) {
      await commands.writeFile(
        `${OUTPUT_DIR}/global-state.json`,
        `${JSON.stringify(measured, null, 2)}\n`
      );
    }
  });
});
