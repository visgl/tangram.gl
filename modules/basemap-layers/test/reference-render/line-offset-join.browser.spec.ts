// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {expect, test} from 'vitest';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const ZOOM = 5;
const WORLD_PIXELS = 512 * 2 ** ZOOM;
const TILE_CENTER = [16.5 * 512, 11.5 * 512];

function longitudeLatitude(x: number, y: number): [number, number] {
  return [
    ((TILE_CENTER[0] + x) / WORLD_PIXELS) * 360 - 180,
    (Math.atan(Math.sinh(Math.PI * (1 - (2 * (TILE_CENTER[1] + y)) / WORLD_PIXELS))) * 180) /
      Math.PI
  ];
}

// All geometry stays in one tile.
const SCENE: ReferenceScene = {
  id: 'line-offset-join',
  style: 'ofm-positron',
  center: longitudeLatitude(0, 0),
  zoom: ZOOM
};

type Point = [number, number];
type LineCase = {
  name: string;
  lines: Point[][];
  layout: Record<string, unknown>;
  paint: Record<string, unknown>;
  maxDisagreement: number;
};

// Screen pixels, y down. A turn of 90 degrees, whose miter of sqrt(2) half widths MapLibre
// offsets exactly; and a straight line, for the caps.
const RIGHT_ANGLE: Point[][] = [
  [
    [-96, -40],
    [0, 56],
    [96, -40]
  ]
];
const STRAIGHT: Point[][] = [
  [
    [-120, 0],
    [120, 0]
  ]
];

// Measured in Chromium with SwiftShader WebGL, XOR over union before / after the offset line
// drew its own joins and caps: round join 4.25% / 0.35%, bevel join 1.98% / 0.43%, miter join
// 0.23% / 0.23%, round caps of a gap 9.36% / 0.34%, round join of a gap 11.57% / 11.63% (13.07%
// with each line's join around its own vertex). Blurred round caps of a gap: 6.44% with the
// ring's inner edge sharp, 0.15% with it faded over the blur. Most of the gap's join difference is along its
// diagonal edges, about a pixel apart in both; MapLibre also fills the gap inside the join.
const CASES: LineCase[] = [
  {
    name: 'round join of an offset line',
    lines: RIGHT_ANGLE,
    layout: {'line-join': 'round'},
    paint: {'line-width': 16, 'line-offset': 24},
    maxDisagreement: 0.01
  },
  {
    name: 'bevel join of an offset line',
    lines: RIGHT_ANGLE,
    layout: {'line-join': 'bevel'},
    paint: {'line-width': 16, 'line-offset': 24},
    maxDisagreement: 0.01
  },
  {
    name: 'miter join of an offset line',
    lines: RIGHT_ANGLE,
    layout: {'line-join': 'miter'},
    paint: {'line-width': 16, 'line-offset': 24},
    maxDisagreement: 0.01
  },
  {
    name: 'round caps of a gap',
    lines: STRAIGHT,
    layout: {'line-cap': 'round'},
    paint: {'line-width': 12, 'line-gap-width': 24},
    maxDisagreement: 0.01
  },
  {
    name: 'blurred round caps of a gap',
    lines: STRAIGHT,
    layout: {'line-cap': 'round'},
    paint: {'line-width': 12, 'line-gap-width': 24, 'line-blur': 16},
    maxDisagreement: 0.01
  },
  {
    name: 'round join of a gap',
    lines: RIGHT_ANGLE,
    layout: {'line-join': 'round'},
    paint: {'line-width': 12, 'line-gap-width': 24},
    maxDisagreement: 0.125
  }
];

function getStyle({lines, layout, paint}: LineCase) {
  return {
    version: 8,
    sources: {
      lines: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: lines.map(line => ({
            type: 'Feature',
            properties: {},
            geometry: {
              type: 'LineString',
              coordinates: line.map(([x, y]) => longitudeLatitude(x, y))
            }
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'lines',
        type: 'line',
        source: 'lines',
        layout,
        paint: {'line-color': '#000000', ...paint}
      }
    ]
  };
}

function compareInk(reference: Uint8ClampedArray, candidate: Uint8ClampedArray) {
  let inkedReference = 0;
  let union = 0;
  let xor = 0;
  for (let index = 0; index < reference.length; index += 4) {
    // Black lines on white. Threshold at half coverage to compare the silhouettes.
    const a = reference[index] < 128;
    const b = candidate[index] < 128;
    inkedReference += Number(a);
    union += Number(a || b);
    xor += Number(a !== b);
  }
  return {inkedReference, disagreement: xor / Math.max(union, 1)};
}

test.each(CASES)('$name', async lineCase => {
  const reference = await renderMapLibre(getStyle(lineCase), SCENE);
  const candidate = await renderBasemapLayer(getStyle(lineCase), SCENE);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);
  const actual = compareInk(reference.pixels, candidate.pixels);
  expect(actual.inkedReference).toBeGreaterThan(0);
  expect(actual.disagreement, 'basemap XOR over union').toBeLessThanOrEqual(lineCase.maxDisagreement);
}, 120_000);
