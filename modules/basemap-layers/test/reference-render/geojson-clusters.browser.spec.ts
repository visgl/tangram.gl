// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The clusters of a GeoJSON source have the properties that MapLibre GL JS gives them: their count,
 * and those that `clusterProperties` reduces from the points that the `filter` of the source
 * selects. `BasemapLayer` used to ignore both properties of the source.
 *
 * Both renderers draw a circle for each cluster, with a color and a radius from its properties, and a
 * label with the values. The text of all labels and the pixels are compared. With
 * `VITE_GEOJSON_CLUSTERS_OUTPUT=1`, a comparison image of each case is written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GEOJSON_CLUSTERS_OUTPUT === '1';

/**
 * The most pixels that can differ. A circle with one point more or less differs by more than 100
 * pixels. The rest are pixels of small text and of a circle with a radius of one pixel.
 */
const MAX_DIFFERENCES = 50;

const renderGlobe = createGlobeRenderer();

const SCENE: ReferenceScene = {
  id: 'geojson-clusters',
  style: 'ofm-positron',
  center: [10, 41],
  zoom: 3
};

/** 160 points around the center of the scene, the same at every run. */
function getPoints() {
  let state = 11;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  return {
    type: 'FeatureCollection',
    features: Array.from({length: 160}, (_, i) => ({
      type: 'Feature',
      properties: {
        name: 'abcdefghijklmnopqrstuvwxyz'[i % 26],
        size: 1 + Math.floor(random() * 9),
        open: random() < 0.6
      },
      geometry: {
        type: 'Point',
        coordinates: [10 + (random() - 0.5) * 84, 41 + (random() - 0.5) * 54]
      }
    }))
  };
}

const CASES: {id: string; source: Record<string, unknown>}[] = [
  {
    // The worker of the GeoJSON sources reduces these.
    id: 'the operators of clusterProperties',
    source: {
      clusterProperties: {
        sum: ['+', ['get', 'size']],
        most: ['max', ['get', 'size']],
        names: ['concat', ['get', 'name']]
      }
    }
  },
  {
    // The main thread reduces these, as each property needs an expression.
    id: 'the reduce expressions of clusterProperties',
    source: {
      clusterProperties: {
        sum: [
          ['+', ['accumulated'], ['get', 'sum']],
          ['case', ['get', 'open'], ['get', 'size'], 0]
        ],
        most: [['max', ['accumulated'], ['get', 'most'], 4], ['get', 'size']],
        names: [
          ['concat', ['accumulated'], '-', ['get', 'names']],
          ['get', 'name']
        ]
      }
    }
  },
  {
    id: 'a filter',
    source: {
      filter: ['all', ['get', 'open'], ['>', ['get', 'size'], 2]],
      clusterMinPoints: 3,
      clusterRadius: 70,
      clusterProperties: {
        sum: ['+', ['get', 'size']],
        most: ['max', ['get', 'size']],
        names: ['concat', ['get', 'name']]
      }
    }
  }
];

/** Circles for the clusters and the points of a source, on white. */
function getStyle(source: Record<string, unknown>): any {
  return {
    version: 8,
    sources: {places: {type: 'geojson', data: getPoints(), cluster: true, ...source}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'clusters',
        type: 'circle',
        source: 'places',
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': ['interpolate', ['linear'], ['get', 'sum'], 0, '#ffe000', 60, '#c00040'],
          'circle-radius': ['+', 8, ['*', 2, ['get', 'point_count']]]
        }
      },
      {
        id: 'points',
        type: 'circle',
        source: 'places',
        filter: ['!', ['has', 'point_count']],
        paint: {'circle-color': '#0060ff', 'circle-radius': ['get', 'size']}
      }
    ]
  };
}

/** A label with the count and the properties of each cluster. */
const LABELS = {
  id: 'labels',
  type: 'symbol',
  source: 'places',
  filter: ['has', 'point_count'],
  layout: {
    'text-field': [
      'concat',
      ['get', 'point_count'],
      ' ',
      ['get', 'sum'],
      ' ',
      ['get', 'most'],
      ' ',
      ['get', 'names']
    ],
    'text-font': ['Noto Sans Regular'],
    'text-size': 9,
    'text-max-width': 100,
    'text-allow-overlap': true
  }
};

/**
 * The number of pixels of each picture that have another color than the 3 by 3 pixels around the
 * same place of the other picture: a channel is more than 30 levels outside of the range there. So
 * the antialiased edges of circles and of text can differ by less than a pixel.
 */
function countDifferences(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  let count = 0;
  for (const [pixels, others] of [
    [a, b],
    [b, a]
  ]) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const isDifferent = [0, 1, 2].some(channel => {
          const range: number[] = [];
          for (let row = Math.max(y - 1, 0); row <= Math.min(y + 1, height - 1); row++) {
            for (let column = Math.max(x - 1, 0); column <= Math.min(x + 1, width - 1); column++) {
              range.push(others[(row * width + column) * 4 + channel]);
            }
          }
          const value = pixels[(y * width + x) * 4 + channel];
          return value < Math.min(...range) - 30 || value > Math.max(...range) + 30;
        });
        count += Number(isDifferent);
      }
    }
  }
  return count;
}

describe.each(CASES)('clusters with $id', ({id, source}) => {
  test('have the properties of MapLibre GL JS, on a map', async () => {
    const {glyphs} = await loadReferenceStyle(SCENE.style);
    const style = {...getStyle(source), glyphs};
    style.layers.push(LABELS);
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
    const difference = countDifferences(reference.pixels, candidate.pixels);
    const labels = [reference.labels, candidate.labels].map(texts => [...new Set(texts)].sort());
    if (OUTPUT) {
      await writeComparison(`geojson clusters ${id}`, [reference.pixels, candidate.pixels], {
        difference,
        labels
      });
    }
    expect([...reference.problems, ...candidate.problems]).toEqual([]);
    expect(labels[0].length, 'clusters that MapLibre draws').toBeGreaterThan(5);
    expect(labels[1]).toEqual(labels[0]);
    expect(difference).toBeLessThanOrEqual(MAX_DIFFERENCES);
  }, 120_000);

  test('draw as with MapLibre GL JS, on a globe', async () => {
    const style = {...getStyle(source), projection: {type: 'globe'}};
    const [longitude, latitude] = SCENE.center;
    const reference = await renderMapLibre(structuredClone(style), SCENE);
    const candidate = await renderGlobe(style, {longitude, latitude, zoom: SCENE.zoom});
    const difference = countDifferences(reference.pixels, candidate);
    if (OUTPUT) {
      await writeComparison(`geojson clusters ${id} globe`, [reference.pixels, candidate], {
        difference
      });
    }
    expect(reference.problems).toEqual([]);
    expect(difference).toBeLessThanOrEqual(MAX_DIFFERENCES);
  }, 120_000);
});
