// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// `within` and `distance` in filters, paint and layout, compared with MapLibre GL JS: the area of each
// color, and the pixels whose color differs.

import {expect, test} from 'vitest';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {DEFAULT_SCENES} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
const [LONGITUDE, LATITUDE] = SCENE.center;
/** Degrees of longitude and latitude per pixel at the center of the scene. */
const STEP_X = 360 / (512 * 2 ** SCENE.zoom);
const STEP_Y = STEP_X * Math.cos((LATITUDE * Math.PI) / 180);

const at = ([x, y]: number[]) => [LONGITUDE + x * STEP_X, LATITUDE - y * STEP_Y];
const square = (x: number, y: number, size: number) =>
  [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]].map(([i, j]) => at([x + i * size, y + j * size]));

/** An area with a hole, and an island in the hole. */
const AREA = {
  type: 'MultiPolygon',
  coordinates: [[square(-110, -110, 200), square(-60, -60, 100)], [square(-25, -25, 30)]]
};

const feature = (type: string, coordinates: unknown) => ({
  type: 'Feature',
  properties: {},
  geometry: {type, coordinates}
});
const collection = (features: unknown[]) => ({
  type: 'geojson',
  data: {type: 'FeatureCollection', features}
});
const range = (count: number, step: number) =>
  Array.from({length: count}, (_, i) => (i - (count - 1) / 2) * step);

const near = (meters: number) => ['<', ['distance', AREA], meters];

const SOURCES = {
  points: collection(
    range(15, 17).flatMap(x => range(15, 17).map(y => feature('Point', at([x, y]))))
  ),
  multipoints: collection(
    range(15, 17).map(x => feature('MultiPoint', range(4, 17).map(y => at([x, y]))))
  ),
  lines: collection(
    range(12, 21).flatMap(y =>
      range(5, 50).map(x => feature('LineString', [at([x - 20, y]), at([x + 20, y + 4])]))
    )
  ),
  // Each has a hole, in which some of the area can lie.
  polygons: collection(
    range(5, 52).flatMap(x =>
      range(5, 52).map(y => feature('Polygon', [square(x - 20, y - 20, 40), square(x - 8, y - 8, 16)]))
    )
  )
};

const color = ['case', near(60), '#ff0000', near(300), '#00ff00', '#0000ff'];

const LAYERS: Record<string, any> = {
  'points in a filter': {
    type: 'circle', source: 'points', filter: ['within', AREA],
    paint: {'circle-radius': 5, 'circle-color': '#ff0000'}
  },
  'points in paint': {
    type: 'circle', source: 'points', paint: {'circle-radius': 5, 'circle-color': color}
  },
  'multipoints in paint': {
    type: 'circle', source: 'multipoints', paint: {'circle-radius': 5, 'circle-color': color}
  },
  'lines in a filter': {
    type: 'line', source: 'lines', filter: ['!', ['within', AREA]],
    paint: {'line-width': 4, 'line-color': color}
  },
  'lines in layout and paint': {
    type: 'line', source: 'lines',
    layout: {'line-sort-key': ['distance', AREA]},
    paint: {'line-width': ['case', ['within', AREA], 8, 3], 'line-color': color}
  },
  'polygons in a filter': {
    type: 'fill', source: 'polygons', filter: near(150),
    paint: {'fill-color': '#ff0000', 'fill-antialias': false}
  },
  'polygons in paint': {
    type: 'fill', source: 'polygons', paint: {'fill-color': color, 'fill-antialias': false}
  }
};

test.each(Object.keys(LAYERS))('%s as MapLibre', async name => {
  const style: any = {
    version: 8,
    sources: SOURCES,
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {id: 'layer', ...LAYERS[name]}
    ]
  };
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  const maplibre = await renderMapLibre(structuredClone(style), SCENE);
  expect(candidate.problems).toEqual([]);
  let drawn = 0;
  let different = 0;
  for (let i = 0; i < maplibre.pixels.length; i += 4) {
    const differences = [0, 1, 2].map(c => Math.abs(candidate.pixels[i + c] - maplibre.pixels[i + c]));
    drawn += Number(Math.max(...maplibre.pixels.slice(i, i + 3)) > 128);
    // Not the antialiased edges.
    different += Number(Math.max(...differences) > 200);
  }
  expect(drawn).toBeGreaterThan(500);
  expect(different / drawn).toBeLessThan(0.002);
}, 120_000);
