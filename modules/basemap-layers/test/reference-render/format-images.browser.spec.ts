// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// Compares images in formatted text (`["format", ["image", ...]]`) with MapLibre GL JS: the place
// and the area of the ink of the images, which are blue, and of the red and green text beside them.

import {beforeAll, describe, expect, test} from 'vitest';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import {DEFAULT_SCENES, VIEWPORT, type ReferenceScene} from './scenes';

const SCENE = DEFAULT_SCENES.find(scene => scene.id === 'paris-liberty-z13.3')!;
/** The view of the globe, and of the labels at its center. */
const GLOBE_SCENE = {...SCENE, center: [0, 0], zoom: 2} as ReferenceScene;
/** The most an edge of the ink of a color may lie from MapLibre's, in pixels. */
const EDGE_TOLERANCE = 1;
/** The most the area of the ink of a color may differ from MapLibre's. */
const AREA_TOLERANCE = 0.05;
/** The pixels at each edge of the frame that show the space around the globe. */
const GLOBE_MARGIN = 100;

const RED = {'text-color': '#ff0000'};
const GREEN = {'text-color': '#00ff00'};
/** An image of the sprite `format-images`: `bar`, `tall`, `sharp` (2 pixels per CSS pixel)… */
const image = (name: unknown) => ['image', name];
const beside = (name: unknown) => ['format', 'Hxg', RED, image(name), {}, 'Hxg', GREEN];
const ON_TWO_LINES = ['format', 'Hxg\n', RED, image('tall'), {}, 'Hxg', GREEN];

type Case = {
  field: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  /** The points of a line, in pixels from the center. By default, the label is at the center. */
  line?: number[][];
  /** The points of more labels, in pixels from the center. */
  points?: number[][];
  zoom?: number;
  options?: RenderOptions;
};

const LINE = [[-150, 40], [150, -20]];
/** 23.5 pixels at zoom 13.25, where an image has its own size at a text size of 20. */
const GROWING_TEXT = {'text-size': ['interpolate', ['linear'], ['zoom'], 13, 20, 14, 34]};

const CASES: Record<string, Case> = {
  'an image beside text': {field: beside('bar')},
  'an image for a sharp screen': {field: beside('sharp')},
  'an image in the middle of the line': {
    field: ['format', 'Hxg', RED, image('bar'), {'vertical-align': 'center'}, 'Hxg', GREEN]
  },
  'text beside a high image': {
    field: [
      'format',
      'Hxg',
      {...RED, 'vertical-align': 'center'},
      image('tall'),
      {},
      '\nHxg',
      GREEN
    ]
  },
  'an image with small text': {
    field: [
      'format',
      'Hxg',
      {...RED, 'font-scale': 0.6},
      image('bar'),
      {'font-scale': 2},
      'Hxg',
      {...GREEN, 'font-scale': 0.5}
    ]
  },
  'an image between integer zooms': {field: ON_TWO_LINES, layout: GROWING_TEXT, zoom: 13.25},
  'a line that ends at an image': {
    field: ['format', 'Hamburg', RED, image('tall'), {}, 'Hafen', GREEN],
    layout: {'text-max-width': 4}
  },
  'a line that ends at a missing image': {
    field: ['format', 'Hamburg', RED, image('nothing'), {}, 'Hafen', GREEN],
    layout: {'text-max-width': 4}
  },
  'the space between letters': {field: beside('bar'), layout: {'text-letter-spacing': 0.4}},
  'a translucent label': {field: beside('bar'), paint: {'text-opacity': 0.5}},
  'an image without the text halo': {
    field: beside('faded'),
    paint: {'text-halo-color': '#ff0000', 'text-halo-width': 1}
  },
  'an anchor and an offset': {
    field: ON_TWO_LINES,
    layout: {'text-anchor': 'bottom-right', 'text-offset': [1, 0.5], 'text-justify': 'right'}
  },
  'a variable anchor': {
    field: ON_TWO_LINES,
    layout: {'text-variable-anchor': ['top'], 'text-radial-offset': 0.5}
  },
  'an image of the data': {field: beside(['get', 'icon']), layout: {'text-rotate': 30}},
  'an image alone': {field: ['format', image('bar'), {}]},
  'right-to-left text': {
    field: ['format', 'سلام', RED, image('corner'), {}, ' مرحبا', GREEN]
  },
  'an icon around the text': {
    field: beside('tall'),
    layout: {'icon-image': 'bar', 'icon-text-fit': 'both', 'icon-text-fit-padding': [4, 6, 4, 6]}
  },
  'a label along a line': {
    field: beside('corner'),
    layout: {'symbol-placement': 'line-center'},
    line: LINE
  },
  'a label along a bend': {
    field: ['format', 'Hamburg', RED, image('corner'), {}, 'Hafen', GREEN],
    layout: {'symbol-placement': 'line-center', 'text-max-angle': 90},
    line: [[-150, 60], [0, 0], [150, 60]]
  },
  'labels that repeat along a line': {
    field: beside('bar'),
    layout: {'symbol-placement': 'line', 'symbol-spacing': 150},
    line: [[-400, 0], [400, 0]]
  },
  'labels near each other along a line': {
    field: ['format', image('bar'), {}, 'Hxg', RED],
    layout: {'symbol-placement': 'line', 'symbol-spacing': 20, 'text-allow-overlap': true},
    line: [[-200, 0], [200, 0]]
  },
  'a label on a turned and pitched map': {
    field: beside('corner'),
    layout: {'text-pitch-alignment': 'map', 'text-rotation-alignment': 'map'},
    options: {pitch: 50, bearing: 40}
  },
  'labels far from the camera and near it': {
    field: beside('corner'),
    points: [[0, -250], [0, 130]],
    options: {pitch: 50}
  },
  'a label along a line far from the camera': {
    field: beside('tall'),
    layout: {'symbol-placement': 'line-center'},
    line: [[-150, -250], [150, -250]],
    options: {pitch: 50}
  }
};

/** The bounds and the area of the ink of each color channel, without `margin` pixels at the edges. */
function getInk(pixels: Uint8ClampedArray, margin: number) {
  const {width, height} = VIEWPORT;
  return [0, 1, 2].map(channel => {
    const getValue = (x: number, y: number) => pixels[(y * width + x) * 4 + channel];
    let max = 0;
    let area = 0;
    for (let y = margin; y < height - margin; y++) {
      for (let x = margin; x < width - margin; x++) {
        max = Math.max(max, getValue(x, y));
        area += getValue(x, y) / 255;
      }
    }
    const bounds = [Infinity, Infinity, -Infinity, -Infinity];
    for (let y = margin; y < height - margin; y++) {
      for (let x = margin; x < width - margin; x++) {
        // The edge of translucent ink has half of its opacity too.
        if (getValue(x, y) > max / 2) {
          bounds[0] = Math.min(bounds[0], x);
          bounds[1] = Math.min(bounds[1], y);
          bounds[2] = Math.max(bounds[2], x);
          bounds[3] = Math.max(bounds[3], y);
        }
      }
    }
    return {bounds, area};
  });
}

/** Checks the ink of each color against that of MapLibre. */
function expectSameInk(
  candidate: Uint8ClampedArray,
  maplibre: Uint8ClampedArray,
  margin = 0
): void {
  const measured = getInk(candidate, margin);
  const expected = getInk(maplibre, margin);
  expect(expected.reduce((sum, {area}) => sum + area, 0)).toBeGreaterThan(50);
  expected.forEach(({bounds, area}, channel) => {
    if (!area) {
      expect(measured[channel].area).toBe(0);
      return;
    }
    bounds.forEach((edge, i) => {
      expect(Math.abs(measured[channel].bounds[i] - edge)).toBeLessThanOrEqual(EDGE_TOLERANCE);
    });
    expect(Math.abs(measured[channel].area / area - 1)).toBeLessThan(AREA_TOLERANCE);
  });
}

describe('images in text-field', () => {
  let glyphs: string | undefined;
  beforeAll(async () => {
    ({glyphs} = await loadReferenceStyle(SCENE.style));
  });
  const renderGlobe = createGlobeRenderer();

  const getStyle = (
    {field, layout, paint = {}, line, points = [[0, 0]]}: Case,
    {center, zoom}: ReferenceScene
  ) => {
    const [longitude, latitude] = center;
    const step = 360 / (512 * 2 ** zoom);
    const toPosition = ([x, y]: number[]) => [
      longitude + x * step,
      latitude - y * step * Math.cos((latitude * Math.PI) / 180)
    ];
    return {
      version: 8,
      glyphs,
      sprite: toFixtureUrl('https://sprites/format-images'),
      sources: {
        label: {
          type: 'geojson',
          data: {
            type: 'Feature',
            properties: {icon: 'corner'},
            geometry: line
              ? {type: 'LineString', coordinates: line.map(toPosition)}
              : {type: 'MultiPoint', coordinates: points.map(toPosition)}
          }
        }
      },
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        {
          id: 'label',
          type: 'symbol',
          source: 'label',
          layout: {
            'text-field': field,
            'text-font': ['Noto Sans Regular'],
            'text-size': 28,
            ...layout
          },
          paint
        }
      ]
    };
  };

  test.each(Object.entries(CASES))('draw %s as MapLibre', async (_, options) => {
    const scene = {...SCENE, zoom: options.zoom ?? SCENE.zoom};
    const style = getStyle(options, scene);
    const candidate = await renderBasemapLayer(structuredClone(style), scene, {}, options.options);
    const maplibre = await renderMapLibre(structuredClone(style), scene, options.options);
    expect(candidate.problems).toEqual([]);
    expectSameInk(candidate.pixels, maplibre.pixels);
  }, 120_000);

  test.each<[string, Case]>([
    ['at a point', {field: ON_TWO_LINES}],
    [
      'along a line',
      {field: beside('corner'), layout: {'symbol-placement': 'line-center'}, line: LINE}
    ]
  ])('draw on a globe %s as MapLibre', async (_, options) => {
    const style = {...getStyle(options, GLOBE_SCENE), projection: {type: 'globe'}};
    const [longitude, latitude] = GLOBE_SCENE.center;
    const candidate = await renderGlobe(style, {longitude, latitude, zoom: GLOBE_SCENE.zoom});
    const maplibre = await renderMapLibre(structuredClone(style), GLOBE_SCENE);
    expectSameInk(candidate, maplibre.pixels, GLOBE_MARGIN);
  }, 120_000);
});
