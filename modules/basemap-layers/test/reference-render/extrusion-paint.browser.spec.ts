// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The paint of `fill-extrusion` layers with GeoJSON buildings, as MapLibre GL JS draws it: an opacity for
 * each building.
 *
 * Each case measures the share of the buildings' pixels whose color differs. As a control, the same style
 * without the property under test must differ much more. With `VITE_EXTRUSION_PAINT_OUTPUT=1`, the renders
 * and the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {getEdgeTolerantDifference, writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_EXTRUSION_PAINT_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'extrusion-paint-z17.3',
  style: 'ofm-positron',
  center: [0.002, 45],
  zoom: 17.3
};

/** The scene on a globe, with buildings as large on the screen, in one tile of zoom 6. */
const GLOBE_SCENE: ReferenceScene = {
  id: 'extrusion-paint-globe-z6',
  style: 'ofm-positron',
  center: [8.4375, 38.8],
  zoom: 6
};
const GLOBE_SOURCE = {maxzoom: 6, buffer: 0};
const GLOBE_SCALE = 2 ** (SCENE.zoom - GLOBE_SCENE.zoom);

type Building = {
  /** West, south, east and north, in units from the center of the scene. */
  box: [number, number, number, number];
  height: number;
  base?: number;
  opacity?: number;
};

/** A row of buildings with different opacities, which hides a part of a row of higher ones. */
const BUILDINGS: Building[] = [
  {box: [-75, -45, -45, -25], height: 25, opacity: 0},
  {box: [-35, -45, -5, -25], height: 25, opacity: 0.3},
  {box: [5, -45, 35, -25], height: 25, opacity: 0.7},
  {box: [45, -45, 75, -25], height: 25, opacity: 1},
  {box: [-75, -18, -30, 2], height: 60, base: 6, opacity: 0.8},
  {box: [-20, -18, 20, 2], height: 60, opacity: 1},
  // The same building twice: only the first one draws.
  {box: [30, -18, 75, 2], height: 60, opacity: 0.4},
  {box: [30, -18, 75, 2], height: 60, opacity: 0.9}
];

/** The buildings around the center of a scene. Their units are `scale` meters. */
function getFeatures({center: [longitude, latitude]}: ReferenceScene, scale: number) {
  const north = scale / 111_195;
  const east = north / Math.cos((latitude * Math.PI) / 180);
  return BUILDINGS.map(({box: [x0, y0, x1, y1], height, base = 0, opacity}) => ({
    type: 'Feature',
    properties: {height: height * scale, base: base * scale, opacity},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]].map(([x, y]) => [
          longitude + x * east,
          latitude + y * north
        ])
      ]
    }
  }));
}

type PaintCase = {
  name: string;
  paint: Record<string, unknown>;
  /** The paint without the property under test. */
  control: Record<string, unknown>;
  isGlobe?: boolean;
  light?: Record<string, unknown>;
  /** The largest share of the buildings' pixels that may differ from MapLibre. */
  limit: number;
};

const OPACITY = ['get', 'opacity'];
const PATTERN = {'fill-extrusion-pattern': 'quarters'};

const CASES: PaintCase[] = [
  {name: 'opacity', paint: {'fill-extrusion-opacity': OPACITY}, control: {}, limit: 0.001},
  {
    name: 'opacity by zoom',
    paint: {
      // At a step of 0.25 zoom, where both renderers use the same zoom.
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 17, OPACITY, 18.2, 1],
      'fill-extrusion-color': ['interpolate', ['linear'], ['zoom'], 17, '#c08040', 18, '#4080c0']
    },
    control: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['zoom'], 17, '#c08040', 18, '#4080c0']
    },
    limit: 0.001
  },
  {
    name: 'opacity of a pattern',
    paint: {...PATTERN, 'fill-extrusion-opacity': OPACITY},
    control: PATTERN,
    limit: 0.01
  },
  {
    name: 'opacity on a globe',
    paint: {'fill-extrusion-opacity': OPACITY},
    control: {},
    isGlobe: true,
    limit: 0.005
  }
];

const MAP_CAMERA = {pitch: 55, bearing: 20};
/** With this pitch, the globe fills the view. */
const GLOBE_CAMERA = {pitch: 40, bearing: 20};

function getStyle({isGlobe, light}: PaintCase, paint: Record<string, unknown>): any {
  const features = isGlobe ? getFeatures(GLOBE_SCENE, GLOBE_SCALE) : getFeatures(SCENE, 1);
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/quarters'),
    ...(isGlobe && {projection: {type: 'globe'}}),
    // On a globe, MapLibre reads only the direction of the light: its length is 1.
    light: {anchor: 'map', position: [1, 200, 40], intensity: 0.4, ...light},
    sources: {
      buildings: {
        type: 'geojson',
        ...(isGlobe && GLOBE_SOURCE),
        data: {type: 'FeatureCollection', features}
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'buildings',
        type: 'fill-extrusion',
        source: 'buildings',
        paint: {
          'fill-extrusion-color': '#c08040',
          'fill-extrusion-height': ['get', 'height'],
          'fill-extrusion-base': ['get', 'base'],
          ...paint
        }
      }
    ]
  };
}

describe('the paint of fill-extrusion', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)('$name', async paintCase => {
    const {name, isGlobe, paint, control, limit} = paintCase;
    const scene = isGlobe ? GLOBE_SCENE : {...SCENE, zoom: name.endsWith('by zoom') ? 17.25 : SCENE.zoom};
    const camera = isGlobe ? GLOBE_CAMERA : MAP_CAMERA;
    const style = getStyle(paintCase, paint);
    const reference = await renderMapLibre(structuredClone(style), scene, camera);
    const without = await renderMapLibre(getStyle(paintCase, control), scene, camera);
    const {center, zoom} = scene;
    const pixels = isGlobe
      ? await renderGlobe(style, {longitude: center[0], latitude: center[1], zoom, ...camera})
      : (await renderBasemapLayer(style, scene, {}, camera)).pixels;
    const measured = {
      difference: getEdgeTolerantDifference(reference.pixels, pixels),
      control: getEdgeTolerantDifference(reference.pixels, without.pixels)
    };
    if (OUTPUT) {
      const renders = [reference.pixels, pixels, without.pixels];
      await writeComparison(`extrusion-paint-${name}`, renders, measured);
    }
    expect(reference.problems).toEqual([]);
    const message = JSON.stringify(measured);
    expect(measured.control, `without the property: ${message}`).toBeGreaterThan(0.2);
    expect(measured.difference, message).toBeLessThan(limit);
  }, 600_000);
});
