// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The size of text and icons on a pitched map and on a pitched globe, measured against MapLibre GL
 * JS. Each case draws a red symbol far from the camera, a green one in the middle of the view and a
 * blue one near the camera, over black, with both renderers. It compares the box around the pixels
 * of each symbol. As a control, the symbols do not all have the size of the one in the middle,
 * unless the style layer sets `icon-offset`. A halo has the same width around all of them. With
 * `VITE_SYMBOL_PERSPECTIVE_OUTPUT=1`, the renders and the boxes of each case are written to
 * `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_PERSPECTIVE_OUTPUT === '1';

const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

// The symbols lie in the middle of a tile's width, so that each line gets one label.
const MAP: ReferenceScene = {
  id: 'symbol-perspective-map',
  style: 'ofm-positron',
  center: [9.9756, 40],
  zoom: 12
};
const MAP_PITCH = 60;
const GLOBE: ReferenceScene = {
  id: 'symbol-perspective-globe',
  style: 'ofm-positron',
  center: [11.25, 0],
  zoom: 3
};
const GLOBE_PITCH = 50;

const mapViewport = new WebMercatorViewport({
  ...VIEWPORT,
  longitude: MAP.center[0],
  latitude: MAP.center[1],
  zoom: MAP.zoom,
  pitch: MAP_PITCH
});

/** The places of the symbols, far, middle and near, and half the length of the lines there. */
const PLACES = {
  map: {
    points: [50, 256, 450].map(y => mapViewport.unproject([256, y]).slice(0, 2)),
    reach: 0.04
  },
  globe: {
    points: [
      [11.25, 30],
      [11.25, 0],
      [11.25, -9]
    ],
    reach: 10
  }
};
type Place = keyof typeof PLACES;

type PerspectiveCase = {
  id: string;
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  line?: 'straight' | 'bent';
  sprite?: string;
};

const TEXT = {'text-field': 'HHHHHH'};
const ICON = {'icon-image': 'disc', 'icon-size': 2};
const LINE = {'symbol-placement': 'line-center'};
/** Large enough that a halo of 8 pixels fits in the quads of the glyphs, which MapLibre cuts. */
const LARGE_TEXT = {'text-field': 'HH', 'text-size': 96};
const TEXT_HALO = {'text-halo-width': 8, 'text-halo-color': ['get', 'color']};

/** These cases look the same on a map and on a globe. */
const VIEWER_CASES: PerspectiveCase[] = [
  {id: 'text', layout: {...TEXT, 'text-offset': [0, 1]}},
  {id: 'icon', layout: ICON, sprite: 'sdf-disc'},
  {id: 'icon with icon-offset', layout: {...ICON, 'icon-offset': [0, 5]}, sprite: 'sdf-disc'},
  {
    id: 'fitted icon',
    layout: {...TEXT, 'icon-image': 'disc', 'icon-text-fit': 'both'},
    sprite: 'sdf-disc'
  },
  {
    id: 'text along a line, facing the viewer',
    layout: {...TEXT, ...LINE, 'text-rotation-alignment': 'viewport'},
    line: 'straight'
  },
  {id: 'halo of text', layout: LARGE_TEXT, paint: TEXT_HALO},
  {
    id: 'halo of an icon',
    layout: {...ICON, 'icon-size': 3},
    paint: {'icon-halo-width': 10, 'icon-halo-color': ['get', 'color']},
    sprite: 'sdf-disc'
  }
];

/** On a globe, `BasemapLayer` draws symbols that lie on the map as billboards. */
const GROUND_CASES: PerspectiveCase[] = [
  {id: 'text on the ground', layout: {...TEXT, 'text-rotation-alignment': 'map'}},
  {
    id: 'icon on the ground',
    layout: {...ICON, 'icon-rotation-alignment': 'map'},
    sprite: 'sdf-disc'
  },
  {id: 'text along a line', layout: {...TEXT, ...LINE}, line: 'straight'},
  {
    id: 'text along a bent line, with an offset',
    layout: {...TEXT, ...LINE, 'text-offset': [0, 1]},
    line: 'bent'
  },
  {
    id: 'halo of text on the ground',
    layout: {...LARGE_TEXT, 'text-rotation-alignment': 'map'},
    paint: TEXT_HALO
  }
];

async function getStyle(
  place: Place,
  {layout, paint, line, sprite}: PerspectiveCase
): Promise<any> {
  const reference = await loadReferenceStyle('ofm-positron');
  const {points, reach} = PLACES[place];
  return {
    version: 8,
    glyphs: reference.glyphs,
    ...(sprite ? {sprite: toFixtureUrl(`https://sprites/${sprite}`)} : {}),
    ...(place === 'globe' ? {projection: {type: 'globe'}} : {}),
    sources: {
      symbols: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: points.map(([x, y], i) => ({
            type: 'Feature',
            properties: {color: COLORS[i]},
            geometry: line
              ? {
                  type: 'LineString',
                  coordinates: [
                    [x - reach, line === 'bent' ? y - reach / 4 : y],
                    [x, y],
                    [x + reach, line === 'bent' ? y - reach / 4 : y]
                  ]
                }
              : {type: 'Point', coordinates: [x, y]}
          }))
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'symbols',
        layout: {
          'text-font': ['Noto Sans Regular'],
          'text-size': 24,
          'text-allow-overlap': true,
          'icon-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': ['get', 'color'], 'icon-color': ['get', 'color'], ...paint}
      }
    ]
  };
}

/** The boxes around the pixels of each color, `left, top, right, bottom`. */
function getColorBoxes(pixels: Uint8ClampedArray): number[][] {
  const {width, height} = VIEWPORT;
  return COLORS.map((_, colorIndex) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const isDrawn = [0, 1, 2].every(k =>
          k === colorIndex ? pixels[i + k] > 100 : pixels[i + k] < 60
        );
        if (isDrawn) {
          box[0] = Math.min(box[0], x);
          box[1] = Math.min(box[1], y);
          box[2] = Math.max(box[2], x + 1);
          box[3] = Math.max(box[3], y + 1);
        }
      }
    }
    return box;
  });
}

/** Compares the boxes of the three symbols in both renders. */
async function compareRenders(
  name: string,
  {layout}: PerspectiveCase,
  reference: Uint8ClampedArray,
  candidate: Uint8ClampedArray
): Promise<void> {
  const expected = getColorBoxes(reference);
  const actual = getColorBoxes(candidate);
  if (OUTPUT) {
    await writeComparison(name, [reference, candidate], {expected, actual});
  }
  const message = JSON.stringify({expected, actual});
  const width = ([left, , right]: number[]) => right - left;
  for (const [i, box] of expected.entries()) {
    expect(box.every(Number.isFinite), message).toBe(true);
    for (const [side, value] of box.entries()) {
      expect(Math.abs(actual[i][side] - value), message).toBeLessThanOrEqual(2);
    }
    expect(Math.abs(width(actual[i]) - width(box)), message).toBeLessThanOrEqual(2);
  }
  const [far, middle, near] = expected.map(width);
  if (layout['icon-offset']) {
    expect(Math.abs(near - far), message).toBeLessThanOrEqual(1);
  } else {
    expect(far, message).toBeLessThan(middle - 2);
    expect(near, message).toBeGreaterThan(middle + 1);
  }
}

describe('symbols on a map pitched 60 degrees', () => {
  test.each([...VIEWER_CASES, ...GROUND_CASES])(
    '$id',
    async symbolCase => {
      const style = await getStyle('map', symbolCase);
      const camera = {pitch: MAP_PITCH};
      const reference = await renderMapLibre(structuredClone(style), MAP, camera);
      const candidate = await renderBasemapLayer(style, MAP, {}, camera);
      expect(reference.problems).toEqual([]);
      expect(candidate.problems).toEqual([]);
      await compareRenders(
        `symbol-perspective-map-${symbolCase.id}`,
        symbolCase,
        reference.pixels,
        candidate.pixels
      );
    },
    120_000
  );
});

describe('symbols on a globe pitched 50 degrees', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(VIEWER_CASES)(
    '$id',
    async symbolCase => {
      const style = await getStyle('globe', symbolCase);
      const camera = {pitch: GLOBE_PITCH};
      const reference = await renderMapLibre(structuredClone(style), GLOBE, camera);
      const [longitude, latitude] = GLOBE.center;
      const candidate = await renderGlobe(style, {longitude, latitude, zoom: GLOBE.zoom, ...camera});
      expect(reference.problems).toEqual([]);
      await compareRenders(
        `symbol-perspective-globe-${symbolCase.id}`,
        symbolCase,
        reference.pixels,
        candidate
      );
    },
    120_000
  );
});
