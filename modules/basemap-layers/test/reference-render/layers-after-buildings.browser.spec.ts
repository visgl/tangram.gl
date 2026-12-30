// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Flat layers after a `fill-extrusion` layer draw over its buildings, as in MapLibre GL JS.
 *
 * Each case draws a building, a flat layer that crosses it, and two towers of a second
 * `fill-extrusion` layer, with both renderers, in a pitched view of a map and on a globe. The flat
 * layer draws over the building, and the towers draw over both. With
 * `VITE_LAYERS_AFTER_BUILDINGS_OUTPUT=1`, a comparison image of each case and the measured values are
 * written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {FIXTURE_ROOT} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LAYERS_AFTER_BUILDINGS_OUTPUT === '1';

const VIEWS = {
  map: {center: [0.002, 0.002] as [number, number], zoom: 16, pitch: 60, bearing: 20},
  // At this zoom, the software renderer of the CI puts the globe in its place in both renderers.
  globe: {center: [4, 4] as [number, number], zoom: 4.6, pitch: 0, bearing: 0}
};

/** The pixels whose color differs by more than this value of 255 in a channel are different. */
const COLOR_TOLERANCE = 32;

/**
 * The most pixels of a case that can be different, of 262,144. Only the edges of the building, of the
 * towers and of the flat layer differ. When the building hid the layers after it, the values of the
 * fill, line, circle and raster layers, and of the background on a globe, were 1,744 to 11,851.
 */
const DIFFERENT_PIXEL_LIMIT = 1000;

const FLAT_LAYERS: Record<string, any> = {
  fill: {type: 'fill', source: 'area', paint: {'fill-color': '#ff0000'}},
  line: {type: 'line', source: 'way', paint: {'line-color': '#ff0000', 'line-width': 20}},
  circle: {type: 'circle', source: 'stops', paint: {'circle-color': '#ff0000', 'circle-radius': 14}},
  heatmap: {type: 'heatmap', source: 'stops', paint: {'heatmap-radius': 40}},
  raster: {
    type: 'raster',
    source: 'image',
    paint: {'raster-opacity': 0.8, 'raster-fade-duration': 0, 'raster-resampling': 'nearest'}
  },
  background: {type: 'background', paint: {'background-color': '#ff0000', 'background-opacity': 0.4}}
};

/** The style of a case. All sizes are in pixels of the ground, from the center of the view. */
function getStyle(id: string, view: keyof typeof VIEWS): any {
  const {center, zoom} = VIEWS[view];
  const pixels = 512 * 2 ** zoom;
  const degrees = 360 / pixels;
  const meters = 40075016.68 / pixels;
  const at = (x: number, y: number) => [center[0] + x * degrees, center[1] + y * degrees];
  const geojson = (type: string, ...coordinates: unknown[]) => ({
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: coordinates.map(value => ({
        type: 'Feature',
        properties: {},
        geometry: {type, coordinates: value}
      }))
    }
  });
  const box = (west: number, south: number, east: number, north: number) => [
    [at(west, south), at(east, south), at(east, north), at(west, north), at(west, south)]
  ];
  const extrusion = (source: string, color: string, height: number) => ({
    id: source,
    type: 'fill-extrusion',
    source,
    paint: {'fill-extrusion-color': color, 'fill-extrusion-height': height * meters}
  });
  return {
    version: 8,
    projection: {type: view === 'globe' ? 'globe' : 'mercator'},
    sources: {
      building: geojson('Polygon', box(-60, -40, 60, 40)),
      towers: geojson('Polygon', box(-30, 60, 30, 100), box(80, -60, 110, -30)),
      area: geojson('Polygon', box(-130, -10, 130, 70)),
      way: geojson('LineString', [at(-150, 10), at(150, 10)]),
      stops: geojson('Point', ...[-90, -30, 30, 90].map(x => at(x, 10))),
      image: {
        type: 'image',
        url: `${location.origin}/${FIXTURE_ROOT}/image-source/quadrants.png`,
        coordinates: [at(-130, 70), at(130, 70), at(130, -10), at(-130, -10)]
      }
    },
    layers: [
      {id: 'ground', type: 'background', paint: {'background-color': '#ffffff'}},
      extrusion('building', '#808080', 50),
      {id: 'flat', ...FLAT_LAYERS[id]},
      extrusion('towers', '#4060c0', 70)
    ]
  };
}

/** The number of pixels that differ by more than `COLOR_TOLERANCE` in a channel. */
function countDifferentPixels(reference: Uint8ClampedArray, candidate: Uint8ClampedArray): number {
  expect(candidate.length).toBe(reference.length);
  let count = 0;
  for (let index = 0; index < reference.length; index += 4) {
    const isDifferent = [0, 1, 2].some(
      channel => Math.abs(reference[index + channel] - candidate[index + channel]) > COLOR_TOLERANCE
    );
    count += isDifferent ? 1 : 0;
  }
  return count;
}

const renderOnGlobe = createGlobeRenderer();

for (const view of ['map', 'globe'] as const) {
  test.each(Object.keys(FLAT_LAYERS))(`a %s layer draws over a building, on a ${view}`, async id => {
    const {center, zoom, pitch, bearing} = VIEWS[view];
    const scene: ReferenceScene = {id: 'layers-after-buildings', style: 'ofm-liberty', center, zoom};
    const style = getStyle(id, view);
    const reference = await renderMapLibre(style, scene, {pitch, bearing});
    const candidate =
      view === 'globe'
        ? await renderOnGlobe(style, {longitude: center[0], latitude: center[1], zoom})
        : // The style has no text.
          (await renderBasemapLayer(style, scene, {}, {pitch, bearing, hasOneDraw: true})).pixels;
    const different = countDifferentPixels(reference.pixels, candidate);
    if (OUTPUT) {
      await writeComparison(`layers-after-buildings-${view}-${id}`, [reference.pixels, candidate], {different});
    }
    expect(different).toBeLessThan(DIFFERENT_PIXEL_LIMIT);
  }, 120_000);
}
