// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The `*-translate` paint properties on a globe, measured against MapLibre GL JS. A style draws one
 * feature with each layer type, in a grid of 3 by 3 cells of the view, and moves all of them by the
 * same offset. In each cell, the test compares the centers of the drawn pixels of the two renderers.
 * The globe covers the whole view, and the cells are far from its center: there, a pixel of a Web
 * Mercator map differs from a pixel of the view.
 *
 * With `VITE_TRANSLATE_GLOBE_OUTPUT=1`, the renders and the measured values of each case are written
 * to `__output__/`.
 */

import {_GlobeViewport as GlobeViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_TRANSLATE_GLOBE_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

const VIEWS = [
  {title: 'zoom 3', longitude: 11.25, latitude: 55, zoom: 3, pitch: 0, bearing: 30},
  {title: 'zoom 6.5', longitude: 11.25, latitude: 55, zoom: 6.5, pitch: 40, bearing: -40}
];
type View = (typeof VIEWS)[number];

const TRANSLATE = [30, -25];
/** The least distance that MapLibre GL JS moves a feature by, in pixels: the control. */
const MIN_CONTROL_DISTANCE = 20;
/** The greatest distance, in pixels, between the centers of a feature in the two renders. */
const MAX_DISTANCE = 0.5;
const BACKGROUND = [0xe0, 0xe0, 0xe0];
const CELLS = 3;

/** The style layer in each cell of the view, by rows from its top left corner. */
const LAYERS: {id: string; type: string; layout?: object; paint?: object}[] = [
  {id: 'fill', type: 'fill', paint: {'fill-color': '#b03020'}},
  {id: 'line', type: 'line', paint: {'line-color': '#206040', 'line-width': 10}},
  {
    id: 'extrusion',
    type: 'fill-extrusion',
    paint: {'fill-extrusion-color': '#a02060', 'fill-extrusion-vertical-gradient': false}
  },
  {id: 'outline', type: 'fill', paint: {'fill-color': '#c08020', 'fill-outline-color': '#000000'}},
  {
    id: 'text',
    type: 'symbol',
    layout: {
      'text-field': 'Label',
      'text-font': ['Noto Sans Regular'],
      'text-size': 20,
      'text-allow-overlap': true
    },
    paint: {'text-color': '#101010'}
  },
  {
    id: 'icon',
    type: 'symbol',
    layout: {'icon-image': 'plain', 'icon-size': 2, 'icon-allow-overlap': true}
  },
  {
    id: 'circle',
    type: 'circle',
    paint: {'circle-color': '#203080', 'circle-radius': 20}
  },
  {
    id: 'flat circle',
    type: 'circle',
    paint: {'circle-color': '#602080', 'circle-radius': 20, 'circle-pitch-alignment': 'map'}
  }
];

/** The part of a layer's paint properties that has `translate`: `text` and `icon` for a symbol. */
function getPrefix({id, type}: (typeof LAYERS)[number]): string {
  return type === 'symbol' ? (id === 'icon' ? 'icon' : 'text') : type;
}

/** A feature for a layer: a point, a line or a square around a place on the globe. */
function getGeometry(type: string, [longitude, latitude]: number[], zoom: number): object {
  if (type === 'circle' || type === 'symbol') {
    return {type: 'Point', coordinates: [longitude, latitude]};
  }
  const worldSize = 512 * 2 ** zoom;
  const toPosition = ([x, y]: number[]) => [
    longitude + (x / worldSize) * 360,
    (Math.atan(
      Math.sinh(Math.asinh(Math.tan((latitude / 180) * Math.PI)) + (y / worldSize) * 2 * Math.PI)
    ) /
      Math.PI) *
      180
  ];
  if (type === 'line') {
    return {
      type: 'LineString',
      coordinates: [
        [-24, -16],
        [0, 20],
        [24, -16]
      ].map(toPosition)
    };
  }
  const ring = [
    [-20, -20],
    [20, -20],
    [20, 20],
    [-20, 20],
    [-20, -20]
  ];
  return {type: 'Polygon', coordinates: [ring.map(toPosition)]};
}

async function getStyle(view: View, translate: number[], anchor: string): Promise<any> {
  const viewport = new GlobeViewport({...VIEWPORT, ...view});
  const cell = VIEWPORT.width / CELLS;
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    projection: {type: 'globe'},
    glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: Object.fromEntries(
      LAYERS.map(({id, type}, index) => {
        const place = viewport.unproject([
          (0.5 + (index % CELLS)) * cell,
          (0.5 + Math.floor(index / CELLS)) * cell
        ]);
        const geometry = getGeometry(type, place, view.zoom);
        return [id, {type: 'geojson', data: {type: 'Feature', properties: {}, geometry}}];
      })
    ),
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {'background-color': `rgb(${BACKGROUND.join(',')})`}
      },
      ...LAYERS.map(layer => {
        const prefix = getPrefix(layer);
        const height = 2e6 / 2 ** view.zoom;
        return {
          ...layer,
          source: layer.id,
          paint: {
            ...layer.paint,
            ...(prefix === 'fill-extrusion' && {'fill-extrusion-height': height}),
            [`${prefix}-translate`]: translate,
            [`${prefix}-translate-anchor`]: anchor
          }
        };
      })
    ]
  };
}

/** The center and the number of the drawn pixels in each cell of a render. */
function getCenters(pixels: Uint8ClampedArray): {x: number; y: number; drawn: number}[] {
  const cells = LAYERS.map(() => ({x: 0, y: 0, weight: 0, drawn: 0}));
  for (let index = 0; index < pixels.length; index += 4) {
    const x = (index / 4) % VIEWPORT.width;
    const y = Math.floor(index / 4 / VIEWPORT.width);
    const column = Math.floor((x / VIEWPORT.width) * CELLS);
    const cell = cells[Math.floor((y / VIEWPORT.height) * CELLS) * CELLS + column];
    const contrast = Math.max(...BACKGROUND.map((value, i) => Math.abs(value - pixels[index + i])));
    if (contrast > 3) {
      cell.x += (x + 0.5) * contrast;
      cell.y += (y + 0.5) * contrast;
      cell.weight += contrast;
      cell.drawn++;
    }
  }
  return cells.map(({x, y, weight, drawn}) => ({x: x / weight, y: y / weight, drawn}));
}

describe.each(VIEWS)('*-translate on a globe at $title', ({title, ...view}) => {
  test.each(['map', 'viewport'])('with the anchor %s', async anchor => {
    const scene: ReferenceScene = {
      id: 'translate-globe',
      style: 'ofm-positron',
      center: [view.longitude, view.latitude],
      zoom: view.zoom
    };
    const {pitch, bearing} = view;
    const camera = {pitch, bearing};
    const style = await getStyle({title, ...view}, TRANSLATE, anchor);
    const reference = await renderMapLibre(structuredClone(style), scene, camera);
    const candidate = await renderGlobe(style, view);
    const control = await renderMapLibre(
      await getStyle({title, ...view}, [0, 0], anchor),
      scene,
      camera
    );
    expect(reference.problems).toEqual([]);

    const centers = [reference.pixels, candidate, control.pixels].map(getCenters);
    const measured = LAYERS.map(({id}, index) => {
      const [expected, drawn, fixed] = centers.map(cells => cells[index]);
      return {
        id,
        pixels: expected.drawn,
        moved: Math.hypot(expected.x - fixed.x, expected.y - fixed.y),
        distance: Math.hypot(expected.x - drawn.x, expected.y - drawn.y)
      };
    });
    if (OUTPUT) {
      await writeComparison(
        `translate-globe-${title}-${anchor}`,
        [reference.pixels, candidate, control.pixels],
        measured
      );
    }
    for (const {id, pixels, moved, distance} of measured) {
      expect(pixels, `pixels of the ${id}`).toBeGreaterThan(200);
      expect(moved, `MapLibre moves the ${id}`).toBeGreaterThan(MIN_CONTROL_DISTANCE);
      expect(distance, `distance between the centers of the ${id}`).toBeLessThan(MAX_DISTANCE);
    }
  }, 180_000);
});
