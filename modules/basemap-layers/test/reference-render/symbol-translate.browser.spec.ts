// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `text-translate` and `icon-translate`, with their `map` and `viewport` anchors, draw and collide
 * where MapLibre GL JS draws them: moved by the offset in pixels on the ground plane, turned with
 * the map (`map`) or kept in its screen direction (`viewport`), on a map turned by 45 degrees, flat
 * and tilted by 45 degrees.
 *
 * Each drawing case draws one point's text or icon over black with both renderers and compares the
 * centroids of their drawn pixels. As a control, MapLibre's untranslated symbol must lie far from
 * its translated one. The collision case translates a red label onto a white one, which MapLibre
 * then hides; untranslated, both are drawn. With `VITE_SYMBOL_TRANSLATE_OUTPUT=1`, the renders and
 * the measured values of each case are written to `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_SYMBOL_TRANSLATE_OUTPUT === '1';

const SCENE: ReferenceScene = {
  id: 'symbol-translate-z4',
  style: 'ofm-positron',
  center: [0, 0],
  zoom: 4
};

const TRANSLATE = [20, 10];

/** The greatest distance, in pixels, between the centroids of a symbol in both renders. */
const MAX_CENTROID_DISTANCE = 2;
/** The least distance, in pixels, between MapLibre's translated and untranslated symbol. */
const MIN_CONTROL_DISTANCE = 10;

type DrawCase = {part: 'text' | 'icon'; anchor: 'map' | 'viewport'; pitch: number};

const CASES: DrawCase[] = (['text', 'icon'] as const).flatMap(part =>
  (['map', 'viewport'] as const).flatMap(anchor =>
    [0, 45].map(pitch => ({part, anchor, pitch}))
  )
);

async function getStyle({part, anchor}: Omit<DrawCase, 'pitch'>, translate = TRANSLATE) {
  const reference = await loadReferenceStyle(SCENE.style);
  const layout =
    part === 'text'
      ? {
          'text-field': 'Label',
          'text-font': ['Noto Sans Regular'],
          'text-size': 24,
          'text-allow-overlap': true
        }
      : {'icon-image': 'plain', 'icon-size': 2, 'icon-allow-overlap': true};
  return {
    version: 8,
    glyphs: reference.glyphs,
    sprite: toFixtureUrl('https://sprites/icon-text-fit'),
    sources: {
      points: {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [{type: 'Feature', geometry: {type: 'Point', coordinates: [0, 0]}, properties: {}}]
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'points',
        layout,
        paint: {
          'text-color': '#ffffff',
          [`${part}-translate`]: translate,
          [`${part}-translate-anchor`]: anchor
        }
      }
    ]
  };
}

/** The centroid of the pixels that are not black, and their number. */
function getCentroid(pixels: Uint8ClampedArray) {
  let n = 0;
  let sx = 0;
  let sy = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index] + pixels[index + 1] + pixels[index + 2] > 192) {
      const pixel = index / 4;
      n++;
      sx += pixel % VIEWPORT.width;
      sy += Math.floor(pixel / VIEWPORT.width);
    }
  }
  return {x: sx / n, y: sy / n, pixels: n};
}

describe('text-translate and icon-translate', () => {
  test.each(CASES)('$part, anchor $anchor, bearing 45, pitch $pitch', async ({part, anchor, pitch}) => {
    const camera = {bearing: 45, pitch};
    const style = await getStyle({part, anchor});
    const reference = await renderMapLibre(structuredClone(style), SCENE, camera);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE, {}, camera);
    const control = await renderMapLibre(await getStyle({part, anchor}, [0, 0]), SCENE, camera);
    expect(reference.problems).toEqual([]);
    expect(candidate.problems).toEqual([]);
    const translated = getCentroid(reference.pixels);
    const drawn = getCentroid(candidate.pixels);
    const untranslated = getCentroid(control.pixels);
    const distance = Math.hypot(drawn.x - translated.x, drawn.y - translated.y);
    if (OUTPUT) {
      await writeComparison(
        `symbol-translate-${part}-${anchor}-pitch-${pitch}`,
        [reference.pixels, control.pixels, candidate.pixels],
        {translated, untranslated, drawn, distance}
      );
    }
    expect(translated.pixels).toBeGreaterThan(100);
    expect(drawn.pixels).toBeGreaterThan(100);
    expect(
      Math.hypot(untranslated.x - translated.x, untranslated.y - translated.y),
      'MapLibre moves the symbol'
    ).toBeGreaterThan(MIN_CONTROL_DISTANCE);
    expect(distance, 'distance between the centroids').toBeLessThan(MAX_CENTROID_DISTANCE);
  }, 120_000);

  test('a translated label collides where it is drawn', async () => {
    const reference = await loadReferenceStyle(SCENE.style);
    // 150 pixels west of the white label at zoom 4, translated 150 pixels east onto it.
    const west = -(150 / (512 * 2 ** SCENE.zoom)) * 360;
    const label = (id: string, color: string, translate: number[]) => ({
      id,
      type: 'symbol',
      source: id,
      layout: {'text-field': 'Label', 'text-font': ['Noto Sans Regular'], 'text-size': 24},
      paint: {'text-color': color, 'text-translate': translate}
    });
    const point = (coordinates: number[]) => ({
      type: 'geojson',
      data: {type: 'Feature', geometry: {type: 'Point', coordinates}, properties: {}}
    });
    const getCollisionStyle = (translate: number[]) => ({
      version: 8,
      glyphs: reference.glyphs,
      sources: {white: point([0, 0]), red: point([west, 0])},
      layers: [
        {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
        label('white', '#ffffff', [0, 0]),
        label('red', '#ff0000', translate)
      ]
    });
    // White pixels and red pixels.
    const count = (pixels: Uint8ClampedArray) => {
      let white = 0;
      let red = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const [r, g, b] = [pixels[index], pixels[index + 1], pixels[index + 2]];
        if (r > 128 && g > 128 && b > 128) white++;
        else if (r > 128 && g < 64 && b < 64) red++;
      }
      return {white, red};
    };
    const style = getCollisionStyle([150, 0]);
    const maplibre = await renderMapLibre(structuredClone(style), SCENE);
    const candidate = await renderBasemapLayer(structuredClone(style), SCENE);
    const apart = await renderMapLibre(getCollisionStyle([0, 0]), SCENE);
    const measured = {maplibre: count(maplibre.pixels), candidate: count(candidate.pixels)};
    if (OUTPUT) {
      await writeComparison(
        'symbol-translate-collision',
        [maplibre.pixels, apart.pixels, candidate.pixels],
        measured
      );
    }
    expect(candidate.problems).toEqual([]);
    // Untranslated, both labels are drawn.
    expect(count(apart.pixels).white).toBeGreaterThan(100);
    expect(count(apart.pixels).red).toBeGreaterThan(100);
    // Translated, MapLibre draws one of them.
    expect(Math.min(measured.maplibre.white, measured.maplibre.red)).toBeLessThan(10);
    expect(measured.candidate.white > 100, 'white label drawn').toBe(measured.maplibre.white > 100);
    expect(measured.candidate.red > 100, 'red label drawn').toBe(measured.maplibre.red > 100);
  }, 120_000);
});
