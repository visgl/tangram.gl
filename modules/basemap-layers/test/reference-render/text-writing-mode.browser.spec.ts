// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Vertical text at points (`text-writing-mode`) and along steep lines, measured against MapLibre
 * GL JS. Each case draws white labels over black with both renderers, and compares the share of the
 * bright pixels of each that the other also draws, at most one pixel away: 0.998 or more on several
 * GPUs, and at most 0.8 for text along a line that is not written vertically.
 */

import {describe, expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const SCENE: ReferenceScene = {
  id: 'text-writing-mode',
  style: 'ofm-positron',
  center: [0, 0],
  zoom: 3
};

type Case = {
  id: string;
  text: string;
  layout: Record<string, unknown>;
  points?: [number, number][];
  camera?: {bearing: number; pitch: number};
};

type LineCase = {
  id: string;
  text: string;
  /** From the middle of the line to its end, in degrees. */
  direction: [number, number];
  layout?: Record<string, unknown>;
  camera?: {bearing: number; pitch: number};
};

const CENTER: [number, number][] = [[0, 0]];

const CASES: Case[] = [
  {id: 'vertical', text: '東京都庁', layout: {'text-writing-mode': ['vertical']}},
  {id: 'horizontal first', text: '東京都庁', layout: {'text-writing-mode': ['horizontal', 'vertical']}},
  {id: 'vertical first', text: '東京都庁', layout: {'text-writing-mode': ['vertical', 'horizontal']}},
  {id: 'a text that is not written vertically', text: 'Tokyo', layout: {'text-writing-mode': ['vertical']}},
  {id: 'Latin letters and digits', text: '東京A1 庁', layout: {'text-writing-mode': ['vertical']}},
  {id: 'punctuation', text: '東、京ー「庁」。', layout: {'text-writing-mode': ['vertical']}},
  {
    id: 'several lines',
    text: '東京都庁第一本庁舎前広場',
    layout: {'text-writing-mode': ['vertical'], 'text-max-width': 4, 'text-line-height': 1.5}
  },
  {
    id: 'anchor, offset and letter spacing',
    text: '東京都庁第一本庁舎',
    layout: {
      'text-writing-mode': ['vertical'],
      'text-max-width': 5,
      'text-anchor': 'top-left',
      'text-offset': [1, 0.5],
      'text-letter-spacing': 0.2
    }
  },
  {
    id: 'text-rotate',
    text: '東京都庁',
    layout: {'text-writing-mode': ['vertical'], 'text-rotate': 30, 'text-offset': [1, 0.5]}
  },
  {
    id: 'variable anchors',
    text: '東京都庁',
    layout: {
      'text-writing-mode': ['vertical'],
      'text-variable-anchor': ['left', 'top'],
      'text-radial-offset': 1
    }
  },
  {
    // The horizontal labels overlap their neighbors, so every second one is vertical.
    id: 'the mode that fits',
    text: '東京都庁',
    layout: {'text-writing-mode': ['horizontal', 'vertical'], 'text-allow-overlap': false},
    points: [
      [1, 10],
      [11, 10],
      [21, 10]
    ]
  },
  {
    id: 'flat on a turned, tilted map',
    text: '東京都庁',
    layout: {'text-writing-mode': ['vertical'], 'text-rotation-alignment': 'map'},
    camera: {bearing: 30, pitch: 45}
  },
  {
    // The spacing of the characters changes with their size.
    id: 'far from the camera',
    text: '東京都庁第一',
    layout: {'text-writing-mode': ['vertical'], 'text-anchor': 'top'},
    points: [[-10, 40]],
    camera: {bearing: 0, pitch: 60}
  },
  {
    // The text runs across the view, where the tilted map does not shorten it.
    id: 'flat and far from the camera',
    text: '東京都庁',
    layout: {
      'text-writing-mode': ['vertical'],
      'text-pitch-alignment': 'map',
      'text-size': 45,
      'text-rotate': -90,
      'text-anchor': 'left'
    },
    points: [[-10, 42]],
    camera: {bearing: 0, pitch: 50}
  }
];

/** The middle of a tile, so that the tile has all of a line. */
const LINE_SCENE: ReferenceScene = {...SCENE, center: [22.5, 21.94]};

const LINE_CASES: LineCase[] = [
  {id: 'a line down', text: '東京都庁', direction: [0, -14]},
  {id: 'a line up', text: '東京都庁', direction: [0, 14]},
  {id: 'a steep line', text: '東京都庁', direction: [7, -14]},
  {id: 'a line that is not steep', text: '東京都庁', direction: [14, -7]},
  {id: 'a number and a code', text: '国道A1号線', direction: [-3, -14]},
  {id: 'a number at the end', text: '国道12', direction: [-3, -14]},
  {id: 'a word', text: '都庁Tokyo', direction: [-3, -14]},
  {id: 'one character down', text: '東', direction: [3, -14]},
  {id: 'one character up', text: '東', direction: [3, 14]},
  {
    id: 'offset and letter spacing',
    text: '東京都庁',
    direction: [0, 14],
    layout: {'text-offset': [0.5, 1], 'text-letter-spacing': 0.3}
  },
  {
    id: 'without text-keep-upright',
    text: '東京都庁',
    direction: [0, -14],
    layout: {'text-keep-upright': false}
  },
  {
    // Steep on the map, and not on the screen.
    id: 'a tilted map',
    text: '東京都庁',
    direction: [10, -14],
    camera: {bearing: 0, pitch: 60}
  },
  {
    id: 'a turned, tilted map',
    text: '東京都庁',
    direction: [14, 2],
    camera: {bearing: 80, pitch: 40}
  }
];

function getLineStyle({text, direction: [x, y], layout}: LineCase): Promise<any> {
  const [cx, cy] = LINE_SCENE.center;
  return getStyle({text, layout: {'symbol-placement': 'line-center', ...layout}}, {
    type: 'LineString',
    coordinates: [
      [cx - x, cy - y],
      [cx + x, cy + y]
    ]
  });
}

function getPointStyle({text, layout, points = CENTER}: Case): Promise<any> {
  return getStyle({text, layout}, {type: 'MultiPoint', coordinates: points});
}

async function getStyle({text, layout}: Pick<Case, 'text' | 'layout'>, geometry: object): Promise<any> {
  const reference = await loadReferenceStyle(SCENE.style);
  return {
    version: 8,
    glyphs: reference.glyphs,
    sources: {
      places: {type: 'geojson', data: {type: 'Feature', geometry, properties: {}}}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'labels',
        type: 'symbol',
        source: 'places',
        layout: {
          'text-field': text,
          'text-font': ['Noto Sans Regular'],
          'text-size': 30,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': '#ffffff'}
      }
    ]
  };
}

/** The share of the bright pixels of `pixels` with a bright pixel of `other` within one pixel. */
function getShare(pixels: Uint8ClampedArray, other: Uint8ClampedArray): number {
  const {width, height} = VIEWPORT;
  let count = 0;
  let near = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (pixels[(y * width + x) * 4] < 128) continue;
      count++;
      let found = false;
      for (let dy = -1; dy <= 1 && !found; dy++) {
        for (let dx = -1; dx <= 1 && !found; dx++) {
          found = other[((y + dy) * width + x + dx) * 4] >= 128;
        }
      }
      near += Number(found);
    }
  }
  expect(count, 'bright pixels').toBeGreaterThan(100);
  return near / count;
}

async function expectSameText(style: any, scene: ReferenceScene, camera?: Case['camera']) {
  const reference = await renderMapLibre(structuredClone(style), scene, camera);
  const candidate = await renderBasemapLayer(structuredClone(style), scene, {}, camera);
  const shares = [
    getShare(reference.pixels, candidate.pixels),
    getShare(candidate.pixels, reference.pixels)
  ];
  expect(Math.min(...shares), JSON.stringify(shares)).toBeGreaterThan(0.97);
}

describe('text-writing-mode', () => {
  test.each(CASES)('$id', async item => {
    await expectSameText(await getPointStyle(item), SCENE, item.camera);
  }, 120_000);
});

describe('text along lines', () => {
  test.each(LINE_CASES)('$id', async item => {
    await expectSameText(await getLineStyle(item), LINE_SCENE, item.camera);
  }, 120_000);
});
