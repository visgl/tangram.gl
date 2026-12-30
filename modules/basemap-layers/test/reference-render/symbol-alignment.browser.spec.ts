// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `icon-pitch-alignment` with each `icon-rotation-alignment`, and the same properties of text, on a
 * turned, pitched map and on a turned, pitched globe, measured against MapLibre GL JS. Each case
 * draws one wide symbol with both renderers, away from the middle of the view, and compares its
 * place, its direction, its proportions and its size on the screen. With
 * `VITE_SYMBOL_ALIGNMENT_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_ALIGNMENT_OUTPUT === '1';
const SIZE = VIEWPORT.width;

const MAP: ReferenceScene = {
  id: 'symbol-alignment-map',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 3.3
};
const MAP_CAMERA = {bearing: 40, pitch: 50};
const GLOBE: ReferenceScene = {
  id: 'symbol-alignment-globe',
  style: 'ofm-positron',
  center: [8, 29.5],
  zoom: 4.8
};
const GLOBE_CAMERA = {bearing: 40, pitch: 30};

type Alignment = 'map' | 'viewport';
type AlignmentCase = {
  id: string;
  rotation: Alignment;
  pitch: Alignment;
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  /** The direction of a line through the symbol, in degrees. */
  line?: number[];
};

// Small symbols: MapLibre GL JS bends a symbol with the globe, and `BasemapLayer` draws it in the
// plane that touches the globe at its place.
const ICON = {'icon-image': 'plain', 'icon-size': 3};
const TEXT = {'text-field': 'HHHH', 'text-font': ['Noto Sans Regular'], 'text-size': 24};

/** Values from the feature. The alignment is not the one that the renderers use. */
const FROM_DATA = {
  'icon-rotation-alignment': ['match', ['get', 'kind'], 'line', 'viewport', 'map'],
  'icon-pitch-alignment': 'auto',
  'icon-offset': ['array', 'number', 2, ['semiliteral', [['get', 'dx'], ['get', 'dy']]]]
};

/** `viewport` for both is how other comparisons draw symbols. */
const ALIGNMENTS: [Alignment, Alignment][] = [
  ['viewport', 'map'],
  ['map', 'viewport'],
  ['map', 'map']
];
const CASES: AlignmentCase[] = [
  ...ALIGNMENTS.flatMap(([rotation, pitch]) => [
    {id: 'icon', rotation, pitch, layout: ICON},
    {id: 'text', rotation, pitch, layout: TEXT},
    {
      id: 'icon, turned, moved and translated',
      rotation,
      pitch,
      layout: {...ICON, 'icon-rotate': 30, 'icon-offset': [0, 5]},
      paint: {'icon-translate': [-20, 15]}
    },
    {
      id: 'text, turned, moved and translated',
      rotation,
      pitch,
      layout: {...TEXT, 'text-rotate': 30, 'text-offset': [0, 1]},
      paint: {'text-translate': [-20, 15]}
    }
  ]),
  ...(['viewport', 'map'] as const).map(pitch => ({
    id: 'icon along a line, turned and moved',
    rotation: 'map' as const,
    pitch,
    layout: {...ICON, 'icon-rotate': 45, 'icon-offset': [0, 3]},
    line: [9, 5]
  })),
  ...(['viewport', 'map'] as const).map(pitch => ({
    id: 'icon kept upright along a line',
    rotation: 'map' as const,
    pitch,
    layout: {...ICON, 'icon-keep-upright': true, 'icon-rotate': 45, 'icon-offset': [0, 3]},
    line: [-9, -5]
  })),
  // MapLibre GL JS reads a rotation alignment that depends on the data as `auto`: `map` along a
  // line, and `viewport` at a point.
  {
    id: 'icon along a line, with its alignment and offset from the data',
    rotation: 'map',
    pitch: 'map',
    layout: {...ICON, ...FROM_DATA},
    line: [9, 5]
  },
  {
    id: 'icon at a point, with its alignment and offset from the data',
    rotation: 'viewport',
    pitch: 'viewport',
    layout: {...ICON, ...FROM_DATA}
  }
];

/** A style of one symbol at `coordinates`, or in the middle of a line there. */
async function getStyle(
  {rotation, pitch, layout, paint, line}: AlignmentCase,
  [lng, lat]: number[],
  isGlobe: boolean
): Promise<any> {
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: {
      symbol: {
        type: 'geojson',
        data: {
          type: 'Feature',
          properties: {kind: line ? 'line' : 'point', dx: 4, dy: 6},
          geometry: line
            ? {
                type: 'LineString',
                coordinates: [-1, 1].map(end => [lng + line[0] * end, lat + line[1] * end])
              }
            : {type: 'Point', coordinates: [lng, lat]}
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbol',
        type: 'symbol',
        source: 'symbol',
        layout: {
          'symbol-placement': line ? 'line-center' : 'point',
          'icon-allow-overlap': true,
          'icon-rotation-alignment': rotation,
          'icon-pitch-alignment': pitch,
          'text-allow-overlap': true,
          'text-rotation-alignment': rotation,
          'text-pitch-alignment': pitch,
          ...layout
        },
        paint: {'text-color': '#ffffff', ...paint}
      }
    ]
  };
}

/**
 * The center, the direction in degrees, the length over the width, and the area of the symbol. A
 * pixel counts with its brightness. The corners of the view do not count: the globe does not cover
 * them.
 */
function measure(pixels: Uint8ClampedArray) {
  let [n, sx, sy, sxx, syy, sxy] = [0, 0, 0, 0, 0, 0];
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const index = (y * SIZE + x) * 4;
      if (Math.hypot(x - SIZE / 2, y - SIZE / 2) > SIZE / 2) continue;
      const weight = Math.max(pixels[index], pixels[index + 1], pixels[index + 2]) / 255;
      n += weight;
      sx += weight * x;
      sy += weight * y;
      sxx += weight * x * x;
      syy += weight * y * y;
      sxy += weight * x * y;
    }
  }
  const [x, y] = [sx / n, sy / n];
  const [xx, yy, xy] = [sxx / n - x * x, syy / n - y * y, sxy / n - x * y];
  const spread = Math.hypot(xx - yy, 2 * xy);
  return {
    area: n,
    x,
    y,
    angle: (-0.5 * Math.atan2(2 * xy, xx - yy) * 180) / Math.PI,
    aspect: Math.sqrt((xx + yy + spread) / (xx + yy - spread))
  };
}

async function compareRenders(
  name: string,
  {layout}: AlignmentCase,
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray
): Promise<void> {
  const [expected, actual] = [measure(reference), measure(candidate)];
  const turn = Math.abs(actual.angle - expected.angle) % 180;
  const difference = {
    distance: Math.hypot(actual.x - expected.x, actual.y - expected.y),
    angle: Math.min(turn, 180 - turn),
    aspect: Math.abs(actual.aspect / expected.aspect - 1),
    size: Math.abs(Math.sqrt(actual.area / expected.area) - 1)
  };
  if (OUTPUT) {
    await writeComparison(name, [reference, candidate], {expected, actual, difference});
  }
  const message = JSON.stringify({expected, actual, difference});
  expect(expected.area, message).toBeGreaterThan(100);
  expect(difference.distance, message).toBeLessThan(1.5);
  expect(difference.angle, message).toBeLessThan(1.5);
  expect(difference.aspect, message).toBeLessThan(0.04);
  // MapLibre GL JS draws a soft edge around an icon. `BasemapLayer` cuts it.
  expect(difference.size, message).toBeLessThan(layout['icon-image'] ? 0.05 : 0.02);
}

const NAMED_CASES = CASES.map(item => ({
  ...item,
  name: `${item.id}, ${item.rotation} rotation and ${item.pitch} pitch`
}));

describe('symbol alignment on a map', () => {
  test.each(NAMED_CASES)(
    '$name',
    async symbolCase => {
      const style = await getStyle(symbolCase, [14, 47], false);
      const reference = await renderMapLibre(structuredClone(style), MAP, MAP_CAMERA);
      const candidate = await renderBasemapLayer(style, MAP, {}, MAP_CAMERA);
      expect(reference.problems).toEqual([]);
      expect(candidate.problems).toEqual([]);
      const name = `symbol-alignment-map-${symbolCase.name}`;
      await compareRenders(name, symbolCase, reference.pixels, candidate.pixels);
    },
    120_000
  );
});

// Neither direction is upside down.
describe.each([
  ['up', [0, 5]],
  ['down', [0, -5]]
])('symbol alignment along a line that runs straight %s', (direction, line) => {
  test.each(NAMED_CASES.filter(({layout}) => layout['icon-keep-upright']))(
    '$name',
    async upright => {
      const symbolCase = {...upright, line};
      const style = await getStyle(symbolCase, [14, 47], false);
      const reference = await renderMapLibre(structuredClone(style), MAP);
      const candidate = await renderBasemapLayer(style, MAP);
      expect(reference.problems).toEqual([]);
      expect(candidate.problems).toEqual([]);
      const name = `symbol-alignment-straight-${direction}-${upright.pitch}`;
      await compareRenders(name, symbolCase, reference.pixels, candidate.pixels);
    },
    120_000
  );
});

describe('symbol alignment on a globe', () => {
  const renderGlobe = createGlobeRenderer();
  // `BasemapLayer` turns icons that are kept upright along lines to the viewer on a globe.
  const isComparable = ({layout, pitch}: AlignmentCase) =>
    !layout['icon-keep-upright'] || pitch === 'viewport';

  test.each(NAMED_CASES.filter(isComparable))(
    '$name',
    async symbolCase => {
      const style = await getStyle(symbolCase, [11, 32], true);
      const reference = await renderMapLibre(structuredClone(style), GLOBE, GLOBE_CAMERA);
      const [longitude, latitude] = GLOBE.center;
      const candidate = await renderGlobe(style, {
        longitude,
        latitude,
        zoom: GLOBE.zoom,
        ...GLOBE_CAMERA
      });
      expect(reference.problems).toEqual([]);
      const name = `symbol-alignment-globe-${symbolCase.name}`;
      await compareRenders(name, symbolCase, reference.pixels, candidate);
    },
    120_000
  );
});
