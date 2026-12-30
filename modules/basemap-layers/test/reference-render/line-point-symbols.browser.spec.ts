// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * With `symbol-placement: point`, a line gets one symbol for each of its parts, at the first vertex
 * of the part, as in MapLibre GL JS. The part of a line that comes from another tile starts in the
 * buffer of the tile, so it gets no symbol there. OpenMapTiles styles place the shields of roads in
 * this way at low zooms.
 */

import {expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const SCENE: ReferenceScene = {
  id: 'line-point-symbols-z3.3',
  style: 'ofm-positron',
  center: [10, 45],
  zoom: 3.3
};

const LINES = [
  {name: 'One line', type: 'LineString', coordinates: [[2, 52], [10, 54], [16, 51], [22, 53]]},
  {
    name: 'Two parts',
    type: 'MultiLineString',
    coordinates: [
      [[4, 44], [8, 47], [10, 44]],
      [[18, 44], [22, 47], [24, 44]]
    ]
  },
  // Longitude 0 is the edge of two tiles.
  {name: 'Two tiles', type: 'LineString', coordinates: [[-5, 38], [-2, 35], [6, 38], [13, 35], [20, 38]]}
];

/** The least share of the pixels that either renderer draws on, and that both draw on. */
const MIN_OVERLAP = 0.9;

test('a symbol at the start of each part of a line', async () => {
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const style = {
    version: 8,
    glyphs,
    sources: {
      lines: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: LINES.map(({name, ...geometry}) => ({
            type: 'Feature',
            geometry,
            properties: {name}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'names',
        type: 'symbol',
        source: 'lines',
        layout: {
          'text-field': ['get', 'name'],
          'text-font': ['Noto Sans Regular'],
          'text-size': 20,
          'text-allow-overlap': true
        },
        paint: {'text-color': '#ffffff'}
      }
    ]
  };
  const reference = await renderMapLibre(structuredClone(style), SCENE);
  const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
  expect(reference.problems).toEqual([]);
  expect(candidate.problems).toEqual([]);

  let either = 0;
  let both = 0;
  for (let index = 0; index < reference.pixels.length; index += 4) {
    const inReference = reference.pixels[index] > 64;
    const inCandidate = candidate.pixels[index] > 64;
    either += inReference || inCandidate ? 1 : 0;
    both += inReference && inCandidate ? 1 : 0;
  }
  expect(either, 'pixels that either renderer draws').toBeGreaterThan(1_000);
  expect(both / either, 'share of them that both draw').toBeGreaterThanOrEqual(MIN_OVERLAP);
}, 120_000);
