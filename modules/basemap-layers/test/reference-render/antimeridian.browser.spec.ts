// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Fills and lines at longitude 180, against MapLibre GL JS: a `MapView` with `repeat` draws copies
 * of the world, as MapLibre does by default. Two copies meet there, and no line may show between
 * them. Each case counts the different pixels in the areas where a shape has one color in
 * MapLibre's picture. With `VITE_ANTIMERIDIAN_OUTPUT=1`, the renders are written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_ANTIMERIDIAN_OUTPUT === '1';

/** The largest difference of a color channel from MapLibre GL JS. */
const MAX_DIFFERENCE = 12;

type EdgeCase = {
  id: string;
  /** Whether the shapes end at longitude 180, as in most data, or continue over it. */
  isCut: boolean;
  /** The place of longitude 180, in pixels to the east of the middle of the view. */
  x: number;
  zoom?: number;
  pitch?: number;
  bearing?: number;
  /** Moves the shapes, in pixels to the east. */
  translate?: number;
};

const CASES: EdgeCase[] = [
  // Longitude 180 to the west of the center of its pixel, and to the east of it.
  {id: 'shapes that end at longitude 180', isCut: true, x: 0.3},
  {id: 'shapes that end at longitude 180, in a view from the west', isCut: true, x: 20.6},
  {id: 'shapes that continue over longitude 180', isCut: false, x: 0.3},
  {id: 'shapes that continue over longitude 180, in a view from the east', isCut: false, x: -20.4},
  {id: 'shapes that end there, on a pitched map', isCut: true, x: 0.6, pitch: 50, bearing: 30},
  {id: 'shapes that continue, on a pitched map', isCut: false, x: 0.6, pitch: 50, bearing: 30},
  {id: 'shapes that end there, on a map of the world', isCut: true, x: 0.6, zoom: 0.6},
  {id: 'shapes that continue, on a map of the world', isCut: false, x: 0.6, zoom: 0.6},
  {id: 'shapes that end there, moved to the east', isCut: true, x: 0.3, translate: 10},
  {id: 'shapes that end there, moved to the west', isCut: true, x: 0.3, translate: -10}
];

const RED = '#ff0000';
/**
 * The layers from north to south: the `y` of the middle of each shape, in pixels south of the
 * equator.
 */
const LAYERS: {y: number; slope?: number; layer: any}[] = [
  {y: -200, layer: {type: 'fill', paint: {'fill-color': RED}}},
  {y: -150, layer: {type: 'fill', paint: {'fill-color': RED, 'fill-outline-color': '#00ff00'}}},
  {
    y: -100,
    layer: {type: 'fill', paint: {'fill-color': RED, 'fill-opacity': 0.5, 'fill-antialias': false}}
  },
  {y: -60, layer: {type: 'line', paint: {'line-color': RED, 'line-width': 12}}},
  {y: -30, layer: {type: 'line', paint: {'line-color': RED, 'line-width': 12, 'line-opacity': 0.5}}},
  {y: 60, slope: 0.4, layer: {type: 'line', paint: {'line-color': RED, 'line-width': 10}}},
  {
    y: 130,
    slope: -0.4,
    layer: {type: 'line', paint: {'line-color': RED, 'line-width': 10, 'line-opacity': 0.5}}
  }
];
/** The half length of each shape and the half height of each fill, in pixels. */
const HALF_LENGTH = 150;
const HALF_HEIGHT = 20;

function getStyle({isCut, zoom = 5, translate}: EdgeCase): any {
  const worldSize = 512 * 2 ** zoom;
  /** A position from pixels to the east of longitude 180 and to the south of the equator. */
  const toLngLat = (x: number, y: number, longitude = 180) => [
    longitude + (x / worldSize) * 360,
    (-Math.atan(Math.sinh((y / worldSize) * 2 * Math.PI)) * 180) / Math.PI
  ];
  const sources: Record<string, any> = {};
  const layers: any[] = [
    {id: 'background', type: 'background', paint: {'background-color': '#000000'}}
  ];
  LAYERS.forEach(({y, slope = 0, layer}, index) => {
    const parts = isCut
      ? [
          {from: -HALF_LENGTH, to: 0, longitude: 180},
          {from: 0, to: HALF_LENGTH, longitude: -180}
        ]
      : [{from: -HALF_LENGTH, to: HALF_LENGTH, longitude: 180}];
    const features = parts.map(({from, to, longitude}) => {
      const at = (x: number, dy: number) => toLngLat(x, y + slope * x + dy, longitude);
      const geometry =
        layer.type === 'line'
          ? {type: 'LineString', coordinates: [at(from, 0), at(to, 0)]}
          : {
              type: 'Polygon',
              coordinates: [
                [
                  at(from, HALF_HEIGHT),
                  at(to, HALF_HEIGHT),
                  at(to, -HALF_HEIGHT),
                  at(from, -HALF_HEIGHT),
                  at(from, HALF_HEIGHT)
                ]
              ]
            };
      return {type: 'Feature', properties: {}, geometry};
    });
    const id = `shape-${index}`;
    sources[id] = {type: 'geojson', data: {type: 'FeatureCollection', features}};
    const paint = {
      ...layer.paint,
      ...(translate && {[`${layer.type}-translate`]: [translate, 0]})
    };
    layers.push({id, source: id, ...layer, paint});
  });
  return {version: 8, sources, layers};
}

/** The number of different pixels in the areas where a shape has one color in `reference`. */
function countDifferences(reference: Uint8ClampedArray, candidate: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  const isDifferent = (i: number, other: Uint8ClampedArray, j: number, limit: number) =>
    [0, 1, 2].some(channel => Math.abs(reference[i + channel] - other[j + channel]) > limit);
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      // The background is black.
      if (reference[i] > 0 && isDifferent(i, candidate, i, MAX_DIFFERENCE)) {
        const isOneColor = [-1, 0, 1].every(dy =>
          [-1, 0, 1].every(dx => !isDifferent(i, reference, i + (dy * width + dx) * 4, 0))
        );
        count += isOneColor ? 1 : 0;
      }
    }
  }
  return count;
}

test.each(CASES)(
  'draws no line in $id',
  async edgeCase => {
    const {id, x, zoom = 5, pitch, bearing} = edgeCase;
    const center: [number, number] = [180 - (x * 360) / (512 * 2 ** zoom), 0];
    const scene: ReferenceScene = {id, style: 'ofm-positron', center, zoom};
    const style = getStyle(edgeCase);
    const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
    const candidate = await renderBasemapLayer(style, scene, {}, {pitch, bearing, repeat: true});
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);

    const differences = countDifferences(reference.pixels, candidate.pixels);
    if (OUTPUT) {
      await writeComparison(`antimeridian-${id}`, [reference.pixels, candidate.pixels], {
        differences
      });
    }
    expect(differences).toBe(0);
  },
  120_000
);

test('draws buildings in front of the ground of the next copy', async () => {
  const box = [
    [174, 1],
    [178.5, 1],
    [178.5, 5],
    [174, 5],
    [174, 1]
  ];
  const style: any = {
    version: 8,
    sources: {
      box: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [box]}}
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'box',
        type: 'fill-extrusion',
        source: 'box',
        paint: {'fill-extrusion-color': RED, 'fill-extrusion-height': 400_000}
      }
    ]
  };
  const scene: ReferenceScene = {id: 'buildings', style: 'ofm-positron', center: [180, 0], zoom: 5};
  // From the west: the top of the building is in front of the ground to the east.
  const view = {pitch: 60, bearing: 90};
  const reference = await renderMapLibre(structuredClone(style), scene, view);
  const candidate = await renderBasemapLayer(style, scene, {}, {...view, repeat: true});
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);
  const differences = countDifferences(reference.pixels, candidate.pixels);
  if (OUTPUT) {
    await writeComparison('antimeridian-buildings', [reference.pixels, candidate.pixels], {
      differences
    });
  }
  expect(differences).toBe(0);
}, 120_000);
