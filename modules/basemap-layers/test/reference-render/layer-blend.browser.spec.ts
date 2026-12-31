// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-layer-blend`, `line-layer-blend` and `raster-layer-blend` blend a whole style layer with the
 * map below it as in MapLibre GL JS.
 *
 * Each case draws one style layer with a blend mode over an opaque, a translucent and a transparent
 * part of the map with both renderers, and measures the share of the pixels whose color differs. As a
 * control, MapLibre with the mode `normal` must differ much more. With `VITE_LAYER_BLEND_OUTPUT=1`, the
 * renders are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const OUTPUT = ((import.meta as any).env || {}).VITE_LAYER_BLEND_OUTPUT === '1';

const IMAGE_URL = new URL('./fixtures/image-source/quadrants.png', import.meta.url).href;

type BlendCase = {
  name: string;
  type: 'fill' | 'line' | 'raster';
  mode: string;
  paint?: Record<string, unknown>;
  camera?: {pitch: number; bearing: number};
  isGlobe?: boolean;
  hasTerrain?: boolean;
  /** Whether a raster layer has tiles, and not an image. */
  hasTiles?: boolean;
  background?: string;
  /** The largest share of the pixels that may differ from MapLibre: antialiased edges. */
  maxDifference?: number;
};

const FILL = {
  'fill-color': ['match', ['get', 'index'], 0, '#d08030', 1, '#5070d0', '#30a040'],
  'fill-opacity': 0.8
};
const LINE = {'line-color': '#d08030', 'line-width': 30, 'line-opacity': 0.7};
const CAMERA = {pitch: 50, bearing: 30};

const CASES: BlendCase[] = [
  ...['multiply', 'screen', 'plus-lighter', 'exclusion', 'hard-light'].flatMap(mode => [
    {name: `${mode}, a fill`, type: 'fill' as const, mode, paint: {...FILL, 'fill-layer-opacity': 0.7}},
    {name: `${mode}, an image`, type: 'raster' as const, mode, paint: {'raster-opacity': 0.8}}
  ]),
  {name: 'multiply, lines on a pitched map', type: 'line', mode: 'multiply', paint: LINE, camera: CAMERA},
  {
    name: 'multiply, a fill over an opaque map',
    type: 'fill',
    mode: 'multiply',
    paint: FILL,
    background: '#f0e8d0'
  },
  {
    name: 'hard-light, a fill on a globe',
    type: 'fill',
    mode: 'hard-light',
    paint: FILL,
    isGlobe: true,
    background: '#f0e8d0'
  },
  {
    name: 'multiply, an image on a globe',
    type: 'raster',
    mode: 'multiply',
    isGlobe: true,
    background: '#f0e8d0'
  },
  ...[false, true].map(isGlobe => ({
    name: `multiply, raster tiles on a ${isGlobe ? 'globe' : 'pitched map'}`,
    type: 'raster' as const,
    mode: 'multiply',
    paint: {'raster-opacity': 0.8},
    camera: isGlobe ? {pitch: 30, bearing: 0} : CAMERA,
    isGlobe,
    hasTiles: true,
    background: '#f0e8d0'
  })),
  {
    name: 'multiply, a fill on a terrain',
    type: 'fill',
    mode: 'multiply',
    paint: FILL,
    camera: {pitch: 50, bearing: 0},
    hasTerrain: true,
    background: '#f0e8d0',
    // The surface of the terrain has other textures than that of MapLibre. Measured: 0.011.
    maxDifference: 0.02
  }
];

/** The color of a pixel may differ by this in a channel. */
const CHANNEL_TOLERANCE = 8;

function getScene({isGlobe, hasTerrain}: BlendCase): ReferenceScene {
  return hasTerrain
    ? {id: 'layer-blend-z12.6', style: 'ofm-positron', center: [-121.816, 46.8], zoom: 12.6}
    : {id: 'layer-blend', style: 'ofm-positron', center: [0, 45], zoom: isGlobe ? 4.3 : 5.3};
}

function getStyle(blendCase: BlendCase, mode: string) {
  const {type, paint, isGlobe, hasTerrain, hasTiles, background} = blendCase;
  const {center, zoom} = getScene(blendCase);
  // The same size on the screen at each zoom.
  const scale = 2 ** (5.3 - zoom);
  const toLngLats = (points: number[][]) =>
    points.map(([x, y]) => [center[0] + x * scale, center[1] + y * scale]);
  const square = (x: number, y: number, size: number, properties = {}) => ({
    type: 'Feature',
    properties,
    geometry: {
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
    }
  });
  const line = (...points: number[][]) => ({
    type: 'Feature',
    properties: {},
    geometry: {type: 'LineString', coordinates: toLngLats(points)}
  });
  const collection = (...features: object[]) => ({
    type: 'geojson',
    data: {type: 'FeatureCollection', features}
  });
  return {
    version: 8,
    ...(isGlobe && {projection: {type: 'globe'}}),
    ...(hasTerrain && {terrain: {source: 'dem', exaggeration: 0.3}}),
    sources: {
      below: collection(
        square(-1.2, 0.6, 1, {color: '#50a060'}),
        square(1.2, 0.6, 1, {color: 'rgba(200, 60, 120, 0.5)'})
      ),
      fill: collection(
        ...[
          [-0.6, 0.4, 1.2],
          [0.8, -0.4, 1.2],
          [0, 0, 0.5]
        ].map(([x, y, size], index) => square(x, y, size, {index}))
      ),
      line: collection(line([-3, -1.5], [3, 1.5]), line([-3, 1.5], [3, -1.5])),
      raster: {
        type: 'image',
        url: IMAGE_URL,
        coordinates: toLngLats([
          [-2, 1.2],
          [2, 1.2],
          [2, -1.2],
          [-2, -1.2]
        ])
      },
      tiles: {type: 'raster', tiles: [IMAGE_URL], tileSize: 512},
      above: collection(line([-3, -0.2], [3, 0.2])),
      ...(hasTerrain && {
        dem: {
          type: 'raster-dem',
          tiles: [toFixtureUrl('https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png')],
          encoding: 'terrarium',
          tileSize: 256,
          minzoom: 11,
          maxzoom: 11,
          bounds: [-121.99, 46.681, -121.642, 46.919]
        }
      })
    },
    layers: [
      ...(background
        ? [{id: 'background', type: 'background', paint: {'background-color': background}}]
        : []),
      {id: 'below', type: 'fill', source: 'below', paint: {'fill-color': ['get', 'color']}},
      {
        id: 'shapes',
        type,
        source: hasTiles ? 'tiles' : type,
        paint: {
          ...paint,
          ...(type === 'raster' ? {'raster-resampling': 'nearest'} : {}),
          [`${type}-layer-blend`]: mode
        }
      },
      {
        id: 'above',
        type: 'line',
        source: 'above',
        paint: {'line-color': '#000000', 'line-width': 6}
      }
    ]
  } as any;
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

describe('the blend mode of a whole layer', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)('$name', async blendCase => {
    const {name, mode, camera = {}, isGlobe, hasTerrain, maxDifference = 0.01} = blendCase;
    const scene = getScene(blendCase);
    const style = getStyle(blendCase, mode);
    const options = hasTerrain ? {...camera, elevation: 0} : camera;
    const reference = await renderMapLibre(structuredClone(style), scene, options);
    const control = await renderMapLibre(getStyle(blendCase, 'normal'), scene, options);
    const [longitude, latitude] = scene.center;
    const candidate = isGlobe
      ? {
          pixels: await renderGlobe(style, {longitude, latitude, zoom: scene.zoom, ...camera}),
          problems: []
        }
      : await renderBasemapLayer(style, scene, {}, camera);
    const measured = {
      difference: getDifference(reference.pixels, candidate.pixels),
      control: getDifference(reference.pixels, control.pixels)
    };
    if (OUTPUT) {
      const renders = [reference, candidate, control].map(({pixels}) => pixels);
      await writeComparison(`layer-blend-${name.replace(/\W+/g, '-')}`, renders, measured);
    }
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    // The part of the layer over the transparent part of the map is the same in all modes.
    expect(measured.control, 'the control').toBeGreaterThan(0.02);
    expect(measured.difference).toBeLessThan(maxDifference);
  }, 600_000);
});
