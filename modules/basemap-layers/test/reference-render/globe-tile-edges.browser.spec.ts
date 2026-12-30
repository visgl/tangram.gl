// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Compares lines, fills and extrusions at the edges of the vector tiles of a globe with MapLibre GL
 * JS's. Each renderer draws the lines and fills of a tile only inside its edges, although the features
 * of the tile go on in its buffer: a translucent feature has one color, and the end of a buffer has no
 * outline. Extrusions go on in the buffer, but the end of a buffer has no walls, and a building that
 * is only in the buffer does not draw. On a globe, `BasemapLayer` used to draw all of the buffers.
 *
 * The scenes have no network data: each is one style layer over one GeoJSON source, on white. With
 * `VITE_GLOBE_TILE_EDGES_OUTPUT=1`, a comparison image of each is written to `__output__/`.
 */

import {expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_GLOBE_TILE_EDGES_OUTPUT === '1';

const renderGlobe = createGlobeRenderer();

const {width: WIDTH, height: HEIGHT} = VIEWPORT;

const polygon = (...rings: number[][][]) => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'Polygon', coordinates: rings}
});
const lines = (...coordinates: number[][][]) => ({
  type: 'Feature',
  properties: {},
  geometry: {type: 'MultiLineString', coordinates}
});
/** A polygon with edges outside most of the views. */
const COVER = polygon([[-70, -70], [70, -70], [70, 70], [-70, 70], [-70, -70]]);
/** One line on an edge of the tiles, and one across their corners. */
const LINES = lines([[-60, 0], [60, 0]], [[-60, -63], [60, 57]]);

/**
 * Two buildings with a courtyard that is open to the west: one in the tile east of longitude 45, and one
 * in this tile and in the tile west of it. The buffer of the western tile ends in both courtyards.
 */
const COURTYARDS = {
  type: 'FeatureCollection',
  features: [
    polygon([[48, 4], [64, 4], [64, 20], [48, 20], [48, 16], [61, 16], [61, 8], [48, 8], [48, 4]]),
    polygon([
      [40, -20], [64, -20], [64, -4], [40, -4], [40, -8], [61, -8], [61, -16], [40, -16], [40, -20]
    ])
  ]
};

const TRANSLUCENT_FILL = {type: 'fill', paint: {'fill-color': '#ff0000', 'fill-opacity': 0.4}};
const TRANSLUCENT_LINE = {'line-color': '#ff0000', 'line-opacity': 0.4};
/** The difference of a channel that counts. A second layer of the translucent red changes one by 61. */
const THRESHOLD = 40;

type Scene = {
  title: string;
  view?: {longitude?: number; latitude?: number; zoom?: number; pitch?: number; bearing?: number};
  data?: unknown;
  source?: Record<string, unknown>;
  layer: Record<string, unknown>;
  /** The most pixels that can differ by more than `THRESHOLD`. */
  limit: number;
};

const SCENES: Scene[] = [
  {
    title: 'a translucent fill',
    view: {longitude: 22.5, latitude: 41},
    layer: TRANSLUCENT_FILL,
    limit: 0
  },
  {
    // The renderers draw the limb of the globe with triangles of different sizes.
    title: 'a translucent fill in a tilted view',
    view: {longitude: 22.5, latitude: 41, pitch: 40, bearing: 60},
    layer: TRANSLUCENT_FILL,
    limit: 100
  },
  {
    title: 'a fill whose tiles have no buffer',
    view: {longitude: 22.5, latitude: 41},
    source: {buffer: 0},
    layer: {type: 'fill', paint: {...TRANSLUCENT_FILL.paint, 'fill-antialias': false}},
    limit: 4
  },
  {
    // The buffers of the four tiles end 22.5 degrees from the center, in the polygon. The thin line
    // steps to the next column of pixels at a different row in some places.
    title: 'the outline of a fill',
    view: {zoom: 2.3},
    data: polygon([[-30, -30], [30, -30], [30, 30], [-30, 30], [-30, -30]]),
    layer: {
      type: 'fill',
      paint: {'fill-color': 'rgba(0, 255, 0, 0.2)', 'fill-outline-color': '#ff0000'}
    },
    limit: 150
  },
  {
    // Four tiles meet in the hole, and their buffers end in it.
    title: 'a fill with a hole',
    view: {pitch: 45, bearing: 25},
    data: polygon(
      [[-14, -12], [14, -12], [14, 12], [-14, 12], [-14, -12]],
      [[-9, -7], [9, -7], [9, 7], [-9, 7], [-9, -7]]
    ),
    source: {buffer: 16},
    layer: {type: 'fill', paint: {'fill-color': '#336699'}},
    limit: 300
  },
  {
    title: 'a polygon that is narrower than a pixel',
    view: {longitude: 10, latitude: 41},
    data: polygon([[-20, 20], [50, 60], [50, 60.1], [-20, 20.1], [-20, 20]]),
    layer: {type: 'fill', paint: {'fill-color': '#0000ff'}},
    limit: 220
  },
  {
    title: 'translucent lines',
    data: LINES,
    layer: {type: 'line', paint: {...TRANSLUCENT_LINE, 'line-width': 16}},
    limit: 20
  },
  {
    title: 'translucent lines with a gap and round caps',
    data: LINES,
    layer: {
      type: 'line',
      layout: {'line-cap': 'round'},
      paint: {...TRANSLUCENT_LINE, 'line-width': 6, 'line-gap-width': 30}
    },
    limit: 20
  },
  {
    // The renderers smooth the edges in different ways. A wall in one courtyard has more pixels.
    title: 'extrusions in the buffer of a tile',
    view: {longitude: 54, pitch: 50, bearing: 70},
    data: COURTYARDS,
    layer: {
      type: 'fill-extrusion',
      paint: {'fill-extrusion-color': '#ff0000', 'fill-extrusion-height': 500_000}
    },
    limit: 3000
  }
];

/** The number of pixels with a channel that differs by more than `threshold`. */
function countDifferences(a: Uint8ClampedArray, b: Uint8ClampedArray, threshold: number): number {
  let count = 0;
  for (let index = 0; index < a.length; index += 4) {
    if ([0, 1, 2].some(channel => Math.abs(a[index + channel] - b[index + channel]) > threshold)) {
      count++;
    }
  }
  return count;
}

test.each(SCENES)('$title', async ({title, view, data = COVER, source, layer, limit}) => {
  const {longitude, latitude, zoom, pitch, bearing} = {
    ...{longitude: 0, latitude: 0, zoom: 3, pitch: 0, bearing: 0},
    ...view
  };
  const style: any = {
    version: 8,
    projection: {type: 'globe'},
    sources: {data: {type: 'geojson', data, ...source}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {id: 'layer', source: 'data', ...layer}
    ]
  };
  const scene: ReferenceScene = {
    id: 'globe-tile-edges',
    style: 'ofm-positron',
    center: [longitude, latitude],
    zoom
  };
  const reference = await renderMapLibre(structuredClone(style), scene, {pitch, bearing});
  expect(reference.problems).toEqual([]);
  const candidate = await renderGlobe(style, {longitude, latitude, zoom, pitch, bearing});
  const difference = countDifferences(reference.pixels, candidate, THRESHOLD);
  if (OUTPUT) {
    await writeComparison(`globe tile edges ${title}`, [reference.pixels, candidate], {difference});
  }
  // The reference draws something: the test does not compare two empty pages.
  const blank = new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(255);
  expect(countDifferences(reference.pixels, blank, THRESHOLD)).toBeGreaterThan(400);
  expect(difference).toBeLessThanOrEqual(limit);
}, 120_000);
