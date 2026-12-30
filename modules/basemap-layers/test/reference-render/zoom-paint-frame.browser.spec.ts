// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The paint of images, the translations and the paint of patterns between two steps of 0.25 zoom
 * levels, against MapLibre GL JS, which evaluates them at each zoom. One picture has a layer for each
 * paint property. With `VITE_ZOOM_PAINT_FRAME_OUTPUT=1`, the renders and the measured values are
 * written to `__output__/`.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const OUTPUT = (import.meta as any).env?.VITE_ZOOM_PAINT_FRAME_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'zoom-paint-frame',
  style: 'ofm-positron',
  center: [11.25, 11.1784],
  zoom: 4.2
};
const IMAGE = new URL('./fixtures/image-source/quadrants.png', import.meta.url).href;

/** A value that is `from` at zoom 4 and `to` at zoom 5. */
const byZoom = (from: unknown, to: unknown) => ['interpolate', ['linear'], ['zoom'], 4, from, 5, to];
const TRANSLATE = byZoom(['literal', [0, 0]], ['literal', [80, 40]]);
const TEXT = {'text-field': 'HB', 'text-size': 32, 'text-font': ['Noto Sans Regular']};

/** The type, the source, the paint and the layout of the layer in each cell. */
const LAYERS: Record<string, [type: string, source: string, paint: object, layout?: object]> = {
  'raster-opacity': ['raster', 'image', {'raster-opacity': byZoom(0, 1)}],
  'raster-brightness-min': ['raster', 'image', {'raster-brightness-min': byZoom(0, 1)}],
  'raster-brightness-max': ['raster', 'image', {'raster-brightness-max': byZoom(1, 0)}],
  'raster-saturation': ['raster', 'image', {'raster-saturation': byZoom(-1, 1)}],
  'raster-contrast': ['raster', 'image', {'raster-contrast': byZoom(-1, 1)}],
  'raster-hue-rotate': ['raster', 'image', {'raster-hue-rotate': byZoom(0, 180)}],
  'circle-translate': ['circle', 'point', {'circle-radius': 20, 'circle-translate': TRANSLATE}],
  'text-translate': ['symbol', 'point', {'text-translate': TRANSLATE}, TEXT],
  'icon-translate': ['symbol', 'point', {'icon-translate': TRANSLATE}, {'icon-image': 'other:framed'}],
  'fill-opacity of a pattern': [
    'fill',
    'square',
    {'fill-pattern': 'other:framed', 'fill-opacity': byZoom(0, 1)}
  ],
  'fill-translate of a pattern': [
    'fill',
    'square',
    {'fill-pattern': 'other:framed', 'fill-translate': TRANSLATE}
  ],
  'fill-color of a pattern': [
    'fill',
    'square',
    {'fill-pattern': 'disc', 'fill-color': byZoom('#ff0000', '#00ffff')}
  ]
};
const NAMES = Object.keys(LAYERS);

const COLUMNS = 4;
const CELL = 128;
/** The middle of the shape in a cell, in pixels. A translation of 16 pixels keeps it in the cell. */
const getCenter = (index: number) => [
  CELL * (index % COLUMNS) + 48,
  CELL * Math.floor(index / COLUMNS) + 112
];

async function getStyle(isGlobe: boolean): Promise<any> {
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const [longitude, latitude] = SCENE.center;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
  const getSource = (index: number) => {
    const [x, y] = getCenter(index);
    const at = (dx: number, dy: number) => viewport.unproject([x + dx, y + dy]);
    const square = [at(-32, -32), at(32, -32), at(32, 32), at(-32, 32)];
    const createData = (type: string, coordinates: unknown) => ({
      type: 'geojson',
      // Without a buffer, a point is in one tile only.
      ...(type === 'Point' && {buffer: 0}),
      data: {type: 'Feature', properties: {}, geometry: {type, coordinates}}
    });
    const sources: Record<string, object> = {
      image: {type: 'image', url: IMAGE, coordinates: square},
      point: createData('Point', at(0, 0)),
      square: createData('Polygon', [[...square, square[0]]])
    };
    return sources[LAYERS[NAMES[index]][1]];
  };
  return {
    version: 8,
    glyphs,
    sprite: [
      {id: 'default', url: toFixtureUrl('https://sprites/sdf-disc')},
      {id: 'other', url: toFixtureUrl('https://sprites/icon-text-fit')}
    ],
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    sources: Object.fromEntries(NAMES.map((name, index) => [name, getSource(index)])),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      ...NAMES.map(name => {
        const [type, , paint, layout = {}] = LAYERS[name];
        const fade = type === 'raster' ? {'raster-fade-duration': 0} : {};
        return {id: name, type, source: name, layout, paint: {...fade, ...paint}};
      })
    ]
  };
}

const renderGlobe = createGlobeRenderer();

test.each(['map', 'globe'])(
  'the paint between two zoom steps on a %s is that of MapLibre GL JS',
  async place => {
    const isGlobe = place === 'globe';
    const style = await getStyle(isGlobe);
    const [longitude, latitude] = SCENE.center;
    const reference = (await renderMapLibre(structuredClone(style), SCENE)).pixels;
    const candidate = isGlobe
      ? await renderGlobe(style, {longitude, latitude, zoom: SCENE.zoom})
      : (await renderBasemapLayer(style, SCENE)).pixels;

    const measured = NAMES.map((name, index) => {
      const [left, top] = getCenter(index).map(middle => middle - 48);
      let inked = 0;
      let different = 0;
      for (let y = top; y < top + CELL; y++) {
        for (let x = left; x < left + CELL; x++) {
          const channels = [0, 1, 2].map(k => (y * VIEWPORT.width + x) * 4 + k);
          inked += channels.some(channel => reference[channel] < 250) ? 1 : 0;
          const isDifferent = (channel: number) =>
            Math.abs(candidate[channel] - reference[channel]) > 12;
          different += channels.some(isDifferent) ? 1 : 0;
        }
      }
      return {name, inked, different};
    });
    if (OUTPUT) {
      await writeComparison(`zoom-paint-frame-${place}`, [reference, candidate], measured);
    }
    for (const {name, inked, different} of measured) {
      const message = JSON.stringify({name, inked, different});
      expect.soft(inked, message).toBeGreaterThan(300);
      // The rest is at the edges. On a globe, they also differ for paint that does not change.
      expect.soft(different / inked, message).toBeLessThan(isGlobe ? 0.1 : 0.05);
    }
  },
  120_000
);
