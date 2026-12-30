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
type Cells = Record<string, [type: string, source: string, paint: object, layout?: object]>;

/**
 * The patterns are in the cells near the center of the view. On a globe, MapLibre GL JS interpolates
 * an image on flat triangles of up to 73 pixels, and `BasemapLayer` places it at each pixel. The
 * mean difference is about 0.1 pixels near the center, and more than 0.2 pixels in the last cell.
 */
const FLAT_LAYERS: Cells = {
  'raster-opacity': ['raster', 'image', {'raster-opacity': byZoom(0, 1)}],
  'raster-brightness-min': ['raster', 'image', {'raster-brightness-min': byZoom(0, 1)}],
  'raster-brightness-max': ['raster', 'image', {'raster-brightness-max': byZoom(1, 0)}],
  'raster-saturation': ['raster', 'image', {'raster-saturation': byZoom(-1, 1)}],
  'raster-contrast': ['raster', 'image', {'raster-contrast': byZoom(-1, 1)}],
  'fill-color of a pattern': [
    'fill',
    'polygon',
    {'fill-pattern': 'disc', 'fill-color': byZoom('#ff0000', '#00ffff')}
  ],
  'fill-translate of a pattern': [
    'fill',
    'polygon',
    {'fill-pattern': 'other:framed', 'fill-translate': TRANSLATE}
  ],
  'raster-hue-rotate': ['raster', 'image', {'raster-hue-rotate': byZoom(0, 180)}],
  'circle-translate': ['circle', 'point', {'circle-radius': 20, 'circle-translate': TRANSLATE}],
  'text-translate': ['symbol', 'point', {'text-translate': TRANSLATE}, TEXT],
  'fill-opacity of a pattern': [
    'fill',
    'polygon',
    {'fill-pattern': 'other:framed', 'fill-opacity': byZoom(0, 1)}
  ],
  'icon-translate': ['symbol', 'point', {'icon-translate': TRANSLATE}, {'icon-image': 'other:framed'}]
};
/** A building is less than a pixel high at this zoom, so that only its color shows. */
const HEIGHT = {'fill-extrusion-height': 1000};
const RAISED_LAYERS: Cells = {
  'fill-extrusion-color': [
    'fill-extrusion',
    'square',
    {...HEIGHT, 'fill-extrusion-color': byZoom('#ff0000', '#00ffff')}
  ],
  'fill-extrusion-opacity': [
    'fill-extrusion',
    'square',
    {...HEIGHT, 'fill-extrusion-opacity': byZoom(0, 1)}
  ],
  'heatmap-opacity': ['heatmap', 'point', {'heatmap-intensity': 3, 'heatmap-opacity': byZoom(0, 1)}],
  'heatmap-intensity': ['heatmap', 'point', {'heatmap-intensity': byZoom(0, 10)}],
  'heatmap-radius': ['heatmap', 'point', {'heatmap-intensity': 3, 'heatmap-radius': byZoom(0, 120)}]
};
const SCENES: Record<string, Cells> = {
  'flat layers': FLAT_LAYERS,
  'extrusions and heatmaps': RAISED_LAYERS
};

const COLUMNS = 4;
const CELL = 128;
/** The middle of the shape in a cell, in pixels. A translation of 16 pixels keeps it in the cell. */
const getCenter = (index: number) => [
  CELL * (index % COLUMNS) + 48,
  CELL * Math.floor(index / COLUMNS) + 112
];

async function getStyle(cells: Cells, isGlobe: boolean): Promise<any> {
  const names = Object.keys(cells);
  const {glyphs} = await loadReferenceStyle(SCENE.style);
  const [longitude, latitude] = SCENE.center;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude, latitude, zoom: SCENE.zoom});
  const getSource = (index: number) => {
    const [x, y] = getCenter(index);
    const at = (dx: number, dy: number) => viewport.unproject([x + dx, y + dy]);
    const getSquare = (half: number) => [
      at(-half, -half),
      at(half, -half),
      at(half, half),
      at(-half, half)
    ];
    const createPolygon = (ring: number[][]) => createData('Polygon', [[...ring, ring[0]]]);
    const createData = (type: string, coordinates: unknown) => ({
      type: 'geojson',
      // Without a buffer, a point is in one tile only.
      ...(type === 'Point' && {buffer: 0}),
      data: {type: 'Feature', properties: {}, geometry: {type, coordinates}}
    });
    const sources: Record<string, object> = {
      image: {type: 'image', url: IMAGE, coordinates: getSquare(32)},
      point: createData('Point', at(0, 0)),
      square: createPolygon(getSquare(32)),
      // GPUs differ in the pixels of an edge that is exactly between two pixels.
      polygon: createPolygon(getSquare(32.3))
    };
    return sources[cells[names[index]][1]];
  };
  return {
    version: 8,
    glyphs,
    sprite: [
      {id: 'default', url: toFixtureUrl('https://sprites/sdf-disc')},
      {id: 'other', url: toFixtureUrl('https://sprites/icon-text-fit')}
    ],
    ...(isGlobe ? {projection: {type: 'globe'}} : {}),
    sources: Object.fromEntries(names.map((name, index) => [name, getSource(index)])),
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      ...names.map(name => {
        const [type, , paint, layout = {}] = cells[name];
        const fade = type === 'raster' ? {'raster-fade-duration': 0} : {};
        return {id: name, type, source: name, layout, paint: {...fade, ...paint}};
      })
    ]
  };
}

const renderGlobe = createGlobeRenderer();

test.each(
  Object.keys(SCENES).flatMap(scene => ['map', 'globe'].map(place => [scene, place] as const))
)(
  'the paint of %s between two zoom steps on a %s is that of MapLibre GL JS',
  async (scene, place) => {
    const isGlobe = place === 'globe';
    const style = await getStyle(SCENES[scene], isGlobe);
    const [longitude, latitude] = SCENE.center;
    const reference = (await renderMapLibre(structuredClone(style), SCENE)).pixels;
    const candidate = isGlobe
      ? await renderGlobe(style, {longitude, latitude, zoom: SCENE.zoom})
      : (await renderBasemapLayer(style, SCENE)).pixels;

    const measured = Object.keys(SCENES[scene]).map((name, index) => {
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
      await writeComparison(`zoom-paint-frame-${scene.replaceAll(' ', '-')}-${place}`, [reference, candidate], measured);
    }
    for (const {name, inked, different} of measured) {
      // The globe of MapLibre GL JS draws holes in a building so large, also if its paint is constant.
      if (isGlobe && name.startsWith('fill-extrusion')) {
        continue;
      }
      const message = JSON.stringify({name, inked, different});
      expect.soft(inked, message).toBeGreaterThan(300);
      // The rest is at the edges. On a globe, they also differ for paint that does not change.
      expect.soft(different / inked, message).toBeLessThan(isGlobe ? 0.1 : 0.05);
    }
  },
  120_000
);
