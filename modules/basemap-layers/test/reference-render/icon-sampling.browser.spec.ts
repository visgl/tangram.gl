// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The pixels of icons, compared with MapLibre GL JS icon by icon. On a map at rest, an icon at the
 * size of its image has the same pixels as its image. Other icons are a mix of these pixels.
 *
 * The `sprites/icon-sampling` fixture has these images, for the pixel ratios 1 and 2:
 *
 * - `sign`: a white image with a dark edge of one pixel. Red pixels are around it.
 * - `disc`: a white disc on transparent black. The pixels of its edge are translucent.
 * - `panel`: an image with an edge of one pixel, and with zones that stretch.
 * - `band`: an image that stretches from its left edge into its last column. Red pixels are around
 *   it.
 * - `field`: the distance field of a disc. The field does not end at the edge of the image.
 * - `fine`: `sign` with two pixels for each CSS pixel, for the pixel ratio 1.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import * as maplibregl from 'maplibre-gl';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {MVTLabelLayer} from '../../src/mvt-label-layer';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre, type RenderOptions} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const SCENE: ReferenceScene = {
  id: 'icon-sampling-z13.3',
  style: 'ofm-positron',
  center: [2.35, 48.85],
  zoom: 13.3
};

/** The icons in a row and in a column, and the distance between them in pixels. */
const COUNT = 10;
const STEP = 44;

/**
 * How far the icons are from a whole pixel, in turn. No icon is near the middle between two pixels,
 * at the pixel ratios 1 and 2: there, a small error of a GPU gives the icon other pixels.
 */
const FRACTIONS = [0, 0.1, 0.35, 0.65, 0.9];

type SamplingCase = {
  name: string;
  /** The images of the icons, one after the other. */
  images: string[];
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
  options?: RenderOptions;
  /** Whether both renderers draw as while the map zooms. */
  isZooming?: boolean;
  /** The least number of icons with the same pixels. By default, the pixels can differ a little. */
  equal?: number;
};

const SHARP = {pixelRatio: 2};
/** The icons fit a label that is not drawn. */
const FITTED = {
  images: ['panel'],
  layout: {
    'text-field': 'Ab',
    'text-font': ['Noto Sans Regular'],
    'text-size': 12,
    'text-allow-overlap': true,
    'icon-text-fit': 'both',
    'icon-text-fit-padding': [2, 3, 2, 3]
  },
  paint: {'text-opacity': 0}
};
const BAND = {
  ...FITTED,
  images: ['band'],
  layout: {...FITTED.layout, 'icon-text-fit-padding': [2, 11, 2, 11]}
};

const CASES: SamplingCase[] = [
  {name: 'at rest', images: ['sign', 'disc'], equal: 100},
  {name: 'at rest, ratio 2', images: ['sign', 'disc'], options: SHARP, equal: 100},
  {name: 'on a turned map at rest', images: ['sign', 'disc'], options: {bearing: 30}, equal: 100},
  // The width of the text gives these icons their place. Some are in the middle between two pixels.
  {name: 'fitted to text, at rest', ...FITTED, equal: 70},
  {name: 'fitted to text, at rest, ratio 2', ...FITTED, options: SHARP, equal: 70},
  {name: 'stretched to the edge, at rest', ...BAND, equal: 70},
  {name: 'zooming', images: ['sign', 'disc'], isZooming: true},
  {name: 'zooming, ratio 2', images: ['sign', 'disc'], options: SHARP, isZooming: true},
  {name: 'fitted to text, zooming', ...FITTED, isZooming: true},
  {name: 'stretched to the edge, zooming', ...BAND, isZooming: true},
  {name: 'stretched to the edge, zooming, ratio 2', ...BAND, options: SHARP, isZooming: true},
  {name: 'ratio 1.5', images: ['sign', 'disc'], options: {pixelRatio: 1.5}},
  {name: 'fitted to text, ratio 1.5', ...FITTED, options: {pixelRatio: 1.5}},
  {name: 'icon-size 0.8', images: ['sign', 'disc'], layout: {'icon-size': 0.8}},
  {name: 'icon-size 0.5', images: ['sign', 'disc'], layout: {'icon-size': 0.5}},
  {name: 'icon-rotate 30', images: ['sign', 'disc'], layout: {'icon-rotate': 30}},
  {name: 'pitch 40', images: ['sign', 'disc'], options: {pitch: 40}},
  {name: 'images with different ratios', images: ['sign', 'fine']},
  {name: 'distance fields', images: ['field'], paint: {'icon-color': '#ffe000'}}
];

/** The first pixel of the first icon's square. The squares around the icons cover the middle. */
const START = (VIEWPORT.width - COUNT * STEP) / 2;

/** Icons in rows and columns on the screen. */
function getStyle(samplingCase: SamplingCase, glyphs: string | undefined): any {
  const {images, layout, paint, options} = samplingCase;
  const [longitude, latitude] = SCENE.center;
  const camera = {longitude, latitude, zoom: SCENE.zoom, ...options};
  const viewport = new WebMercatorViewport({...VIEWPORT, ...camera});
  const features = Array.from({length: COUNT ** 2}, (_, index) => {
    const place = [index % COUNT, Math.floor(index / COUNT)].map(
      count => START + (count + 0.5) * STEP + FRACTIONS[count % FRACTIONS.length]
    );
    return {
      type: 'Feature',
      properties: {image: images[index % images.length]},
      geometry: {type: 'Point', coordinates: viewport.unproject(place)}
    };
  });
  return {
    version: 8,
    glyphs,
    sprite: toFixtureUrl('https://sprites/icon-sampling'),
    sources: {
      points: {type: 'geojson', maxzoom: 18, data: {type: 'FeatureCollection', features}}
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#4080c0'}},
      {
        id: 'icons',
        type: 'symbol',
        source: 'points',
        layout: {'icon-image': ['get', 'image'], 'icon-allow-overlap': true, ...layout},
        paint: {...paint}
      }
    ]
  };
}

/**
 * Compares the squares around the icons: the number of squares with the same pixels, and the mean
 * and the largest difference of the pixels that show an icon.
 */
function compareIcons(candidate: Uint8ClampedArray, reference: Uint8ClampedArray, ratio: number) {
  const size = VIEWPORT.width * ratio;
  const step = STEP * ratio;
  let equal = 0;
  let sum = 0;
  let count = 0;
  let largest = 0;
  for (let index = 0; index < COUNT ** 2; index++) {
    const left = START * ratio + (index % COUNT) * step;
    const top = START * ratio + Math.floor(index / COUNT) * step;
    let largestOfIcon = 0;
    for (let y = top; y < top + step; y++) {
      for (let x = left; x < left + step; x++) {
        let difference = 0;
        let isIcon = false;
        for (let at = (y * size + x) * 4, channel = 0; channel < 3; channel++) {
          const [a, b, background] = [candidate, reference, reference].map(
            (pixels, k) => pixels[(k === 2 ? 0 : at) + channel]
          );
          difference = Math.max(difference, Math.abs(a - b));
          isIcon ||= Math.abs(a - background) > 2 || Math.abs(b - background) > 2;
        }
        largestOfIcon = Math.max(largestOfIcon, difference);
        sum += isIcon ? difference : 0;
        count += isIcon ? 1 : 0;
      }
    }
    equal += largestOfIcon <= 1 ? 1 : 0;
    largest = Math.max(largest, largestOfIcon);
  }
  return {equal, mean: sum / count, largest, count};
}

describe('the pixels of icons', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as any).devicePixelRatio;
  });

  test.each(CASES)('$name', async samplingCase => {
    const {options = {}, isZooming, equal} = samplingCase;
    const {pixelRatio = 1} = options;
    const {glyphs} = await loadReferenceStyle(SCENE.style);
    const style = getStyle(samplingCase, glyphs);
    Object.defineProperty(window, 'devicePixelRatio', {value: pixelRatio, configurable: true});
    if (isZooming) {
      vi.spyOn(maplibregl.Map.prototype, 'isZooming').mockReturnValue(true);
      vi.spyOn(MVTLabelLayer.prototype, 'getImagePixelRatio').mockReturnValue(0);
    }
    const reference = await renderMapLibre(structuredClone(style), SCENE, options);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, options);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const measured = compareIcons(candidate.pixels, reference.pixels, pixelRatio);
    const message = JSON.stringify(measured);
    expect(measured.count, message).toBeGreaterThan(5_000);
    if (equal) {
      expect(measured.equal, message).toBeGreaterThanOrEqual(equal);
    } else {
      expect(measured.mean, message).toBeLessThan(2);
      // MapLibre GL JS rounds the places of the parts of an icon to 1/16 pixel.
      expect(measured.largest, message).toBeLessThan(32);
    }
  }, 120_000);
});
