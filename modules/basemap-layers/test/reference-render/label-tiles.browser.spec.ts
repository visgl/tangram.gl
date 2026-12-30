// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The buffer of a tile repeats the points near its edges, but only the tile that a point lies in
 * labels it. On a globe, `BasemapLayer` drew a label for each tile that had the point: translucent
 * icons were darker than in MapLibre GL JS, texts were heavier, and a label with variable anchors was
 * there two times.
 *
 * All symbols are near one corner of four tiles, in one frame of each renderer.
 */

import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const renderGlobe = createGlobeRenderer();

/** The center of the view, 0.3 degrees from a corner of four tiles of zoom level 3. */
const [LONGITUDE, LATITUDE] = [45.3, 41.3];
const ZOOM = 3;
const BACKGROUND = 0xe0;

const TEXT = {'text-field': 'A B', 'text-font': ['Noto Sans Regular'], 'text-size': 24};
const OVERLAP = {'text-allow-overlap': true, 'icon-allow-overlap': true};
const HALF = {'icon-opacity': 0.5};

/** The symbols, and their places in pixels from the center of the view. */
const SYMBOLS: {id: string; place: number[]; layout: object; paint?: object}[] = [
  {id: 'text', place: [-90, -90], layout: {...TEXT, ...OVERLAP}},
  {id: 'icon', place: [0, 0], layout: {'icon-image': 'plain', 'icon-size': 2, ...OVERLAP}, paint: HALF},
  {
    id: 'text on an icon',
    place: [90, -90],
    layout: {'icon-image': 'plain', 'icon-text-fit': 'both', ...TEXT, ...OVERLAP},
    paint: HALF
  },
  {
    id: 'text with variable anchors',
    place: [-90, 90],
    layout: {...TEXT, 'text-variable-anchor': ['top', 'bottom'], 'text-radial-offset': 0.5}
  },
  {
    id: 'text and icon with variable anchors',
    place: [90, 90],
    layout: {
      ...TEXT,
      'icon-image': 'plain',
      'text-variable-anchor': ['left', 'right'],
      'text-radial-offset': 1,
      'icon-allow-overlap': true,
      'icon-ignore-placement': true
    },
    paint: HALF
  }
];

async function getStyle(): Promise<any> {
  const viewport = new GlobeViewport({
    ...VIEWPORT,
    longitude: LONGITUDE,
    latitude: LATITUDE,
    zoom: ZOOM
  });
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    projection: {type: 'globe'},
    glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: SYMBOLS.map(({id, place: [x, y]}) => ({
            type: 'Feature',
            properties: {id},
            geometry: {
              type: 'Point',
              coordinates: viewport.unproject([VIEWPORT.width / 2 + x, VIEWPORT.height / 2 + y])
            }
          }))
        }
      }
    },
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {'background-color': `rgb(${BACKGROUND}, ${BACKGROUND}, ${BACKGROUND})`}
      },
      ...SYMBOLS.map(({id, layout, paint}) => ({
        id,
        type: 'symbol',
        source: 'points',
        filter: ['==', ['get', 'id'], id],
        layout,
        paint: {'text-color': '#101010', ...paint}
      }))
    ]
  };
}

/** The weight of the drawn colors in a square around a place, and their center from this place. */
function measureSymbol(pixels: Uint8ClampedArray, [x, y]: number[]) {
  const reach = 44;
  const total = {weight: 0, x: 0, y: 0};
  for (let dy = -reach; dy < reach; dy++) {
    for (let dx = -reach; dx < reach; dx++) {
      const index =
        ((VIEWPORT.height / 2 + y + dy) * VIEWPORT.width + VIEWPORT.width / 2 + x + dx) * 4;
      const weight = Math.max(
        ...[0, 1, 2].map(channel => Math.abs(pixels[index + channel] - BACKGROUND))
      );
      // Ignore the rounding of the background.
      if (weight > 3) {
        total.weight += weight;
        total.x += (dx + 0.5) * weight;
        total.y += (dy + 0.5) * weight;
      }
    }
  }
  return {
    weight: total.weight,
    center: [total.x / total.weight, total.y / total.weight]
  };
}

test('a globe draws the symbols near the corner of four tiles one time, as MapLibre GL JS does', async () => {
  const scene: ReferenceScene = {
    id: 'label-tiles',
    style: 'ofm-positron',
    center: [LONGITUDE, LATITUDE],
    zoom: ZOOM
  };
  const camera = {pitch: 0, bearing: 0};
  const style = await getStyle();
  const reference = await renderMapLibre(structuredClone(style), scene, camera);
  const candidate = await renderGlobe(style, {
    longitude: LONGITUDE,
    latitude: LATITUDE,
    zoom: ZOOM,
    ...camera
  });
  expect(reference.problems).toEqual([]);
  const measured = SYMBOLS.map(({id, place}) => {
    const expected = measureSymbol(reference.pixels, place);
    const actual = measureSymbol(candidate, place);
    return {
      id,
      weight: actual.weight / expected.weight,
      distance: Math.hypot(
        actual.center[0] - expected.center[0],
        actual.center[1] - expected.center[1]
      )
    };
  });
  await writeComparison('label-tiles', [reference.pixels, candidate], measured);
  for (const {id, weight, distance} of measured) {
    const message = `${id}: weight ${weight.toFixed(3)}, distance ${distance.toFixed(3)}`;
    expect.soft(Math.abs(weight - 1), message).toBeLessThan(0.1);
    expect.soft(distance, message).toBeLessThan(1);
  }
}, 120_000);
