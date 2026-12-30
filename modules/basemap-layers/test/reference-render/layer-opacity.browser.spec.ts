// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `line-layer-opacity` and `fill-layer-opacity` draw as MapLibre GL JS draws them: the opacity
 * applies once to the whole style layer, after its features have drawn over each other with their
 * own opacity.
 *
 * Each case draws one style layer of overlapping GeoJSON features, between a square below it and a
 * line above it, with both renderers, and measures the share of the pixels whose color differs. As
 * a control, MapLibre without the layer opacity must differ from MapLibre with it much more. With
 * `VITE_LAYER_OPACITY_OUTPUT=1`, each case's renders are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LAYER_OPACITY_OUTPUT === '1';

/** The features cross the edge between two tiles, at longitude 0. */
const SCENE: ReferenceScene = {
  id: 'layer-opacity-z5.3',
  style: 'ofm-positron',
  center: [0, 45],
  zoom: 5.3
};

/** The coordinates of a software GPU are less exact on a globe at a higher zoom. */
const GLOBE_SCENE: ReferenceScene = {...SCENE, id: 'layer-opacity-z4.3', zoom: 4.3};

/** The most that a color channel of a pixel may differ. */
const CHANNEL_TOLERANCE = 8;

type Points = (points: number[][]) => number[][];

const square = (toLngLats: Points, x: number, y: number, size: number) => ({
  type: 'Polygon',
  coordinates: [
    toLngLats([
      [x - size, y - size],
      [x + size, y - size],
      [x + size, y + size],
      [x - size, y + size],
      [x - size, y - size]
    ])
  ]
});
const line = (toLngLats: Points, ...points: number[][]) => ({
  type: 'LineString',
  coordinates: toLngLats(points)
});

/** Two lines that cross each other, and one that crosses itself. */
const createLines = (toLngLats: Points) => [
  line(toLngLats, [-3, -1.5], [3, 1.5]),
  line(toLngLats, [-3, 1.5], [3, -1.5]),
  line(toLngLats, [-2, 0], [2, 0], [0, 1.6], [0, -1.6])
];
const createSquares = (toLngLats: Points) => [
  square(toLngLats, -0.6, 0.4, 1.2),
  square(toLngLats, 0.8, -0.4, 1.2),
  square(toLngLats, 0, 0, 0.5)
];

type OpacityCase = {
  name: string;
  type: 'fill' | 'line';
  paint: Record<string, unknown>;
  layout?: Record<string, unknown>;
  /** The value of `<type>-layer-opacity`. */
  opacity: unknown;
  camera?: {pitch: number; bearing: number};
  isGlobe?: boolean;
  /** The largest share of the drawn pixels that may differ from MapLibre: antialiased edges. */
  maxDifference: number;
};

const CASES: OpacityCase[] = [
  {
    name: 'crossing lines',
    type: 'line',
    paint: {'line-color': '#d04030', 'line-width': 30},
    opacity: 0.5,
    maxDifference: 0.01
  },
  {
    name: 'translucent lines',
    type: 'line',
    paint: {'line-color': '#d04030', 'line-width': 30, 'line-opacity': 0.5},
    layout: {'line-cap': 'round', 'line-join': 'round'},
    opacity: 0.5,
    maxDifference: 0.01
  },
  {
    name: 'an opacity by zoom',
    type: 'line',
    paint: {'line-color': '#d04030', 'line-width': 30},
    opacity: ['interpolate', ['linear'], ['zoom'], 5, 0, 6, 1],
    maxDifference: 0.01
  },
  {
    name: 'lines on a pitched and turned map',
    type: 'line',
    paint: {'line-color': '#d04030', 'line-width': 30},
    opacity: 0.5,
    camera: {pitch: 50, bearing: 30},
    maxDifference: 0.01
  },
  {
    name: 'overlapping fills',
    type: 'fill',
    paint: {'fill-color': ['match', ['get', 'index'], 0, '#d04030', 1, '#3050d0', '#30a040']},
    opacity: 0.5,
    maxDifference: 0.01
  },
  {
    name: 'translucent fills',
    type: 'fill',
    paint: {'fill-color': '#3050d0', 'fill-opacity': 0.5, 'fill-outline-color': '#000000'},
    opacity: 0.6,
    maxDifference: 0.01
  },
  {
    name: 'an opacity of 0',
    type: 'fill',
    paint: {'fill-color': '#3050d0'},
    opacity: 0,
    maxDifference: 0.01
  },
  {
    name: 'translucent lines on a globe',
    type: 'line',
    paint: {'line-color': '#d04030', 'line-width': 30, 'line-opacity': 0.5},
    layout: {'line-cap': 'round', 'line-join': 'round'},
    opacity: 0.5,
    camera: {pitch: 50, bearing: 30},
    isGlobe: true,
    // Without the layer opacity, 1.3 % of the pixels differ, at the edges of the lines.
    maxDifference: 0.018
  },
  {
    name: 'translucent fills on a globe',
    type: 'fill',
    paint: {'fill-color': '#3050d0', 'fill-opacity': 0.5, 'fill-outline-color': '#000000'},
    opacity: 0.6,
    isGlobe: true,
    maxDifference: 0.01
  }
];

function getStyle(
  {type, paint, layout, opacity, isGlobe}: OpacityCase,
  hasLayerOpacity: boolean
): any {
  const {center, zoom} = isGlobe ? GLOBE_SCENE : SCENE;
  // The same size on the screen at each zoom.
  const scale = 2 ** (SCENE.zoom - zoom);
  const toLngLats: Points = points =>
    points.map(([x, y]) => [center[0] + x * scale, center[1] + y * scale]);
  const geometries = (type === 'line' ? createLines : createSquares)(toLngLats);
  const features = geometries.map((geometry, index) => ({
    type: 'Feature',
    properties: {index},
    geometry
  }));
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    sources: {
      below: {type: 'geojson', data: {type: 'Feature', properties: {}, geometry: square(toLngLats, -2, -1, 1)}},
      above: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: line(toLngLats, [-3, -0.2], [3, 0.2])}
      },
      shapes: {type: 'geojson', data: {type: 'FeatureCollection', features}}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#f0f0e0'}},
      {id: 'below', type: 'fill', source: 'below', paint: {'fill-color': '#208020'}},
      {
        id: 'shapes',
        type,
        source: 'shapes',
        ...(layout ? {layout} : {}),
        paint: {...paint, ...(hasLayerOpacity ? {[`${type}-layer-opacity`]: opacity} : {})}
      },
      {
        id: 'above',
        type: 'line',
        source: 'above',
        paint: {'line-color': '#000000', 'line-width': 6}
      }
    ]
  };
}

/** The share of the pixels whose color differs by more than `CHANNEL_TOLERANCE` in a channel. */
function getDifference(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let different = 0;
  for (let index = 0; index < a.length; index += 4) {
    if ([0, 1, 2].some(c => Math.abs(a[index + c] - b[index + c]) > CHANNEL_TOLERANCE)) {
      different++;
    }
  }
  return different / (a.length / 4);
}

describe('the opacity of a whole layer', () => {
  const renderGlobe = createGlobeRenderer();

  /** Draws a style with `BasemapLayer`. */
  async function renderLayer(style: any, {isGlobe, camera}: OpacityCase) {
    if (!isGlobe) {
      return await renderBasemapLayer(style, SCENE, {}, camera);
    }
    const {center, zoom} = GLOBE_SCENE;
    const viewState = {longitude: center[0], latitude: center[1], zoom, ...camera};
    return {pixels: await renderGlobe(style, viewState), problems: []};
  }

  test.each(CASES)('$name', async opacityCase => {
    const {name, camera = {}, isGlobe, maxDifference} = opacityCase;
    const scene = isGlobe ? GLOBE_SCENE : SCENE;
    const style = getStyle(opacityCase, true);
    const reference = await renderMapLibre(style, scene, camera);
    const control = await renderMapLibre(getStyle(opacityCase, false), scene, camera);
    const candidate = await renderLayer(style, opacityCase);
    const measured = {
      difference: getDifference(reference.pixels, candidate.pixels),
      // Without the layer opacity.
      control: getDifference(reference.pixels, control.pixels)
    };
    if (OUTPUT) {
      const renders = [reference, candidate, control].map(({pixels}) => pixels);
      await writeComparison(`layer-opacity-${name}`, renders, measured);
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    expect(measured.control, 'the control').toBeGreaterThan(5 * maxDifference);
    expect(measured.difference).toBeLessThan(maxDifference);
  }, 600_000);
});
