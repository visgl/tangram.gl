// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The images and mix of a cross-faded pattern at one frame, as MapLibre GL JS 6.13 draws them and
 * as `BasemapLayer` draws them. MapLibre's side runs MapLibre's own source: `ZoomHistory`,
 * `EvaluationParameters`, the cross-faded properties and `updatePatternPositionsInProgram`.
 *
 * MapLibre builds a tile's image atlas in its worker, which evaluates the style with a new zoom
 * history (no integer zoom crossed): a `fill-pattern` that depends only on the zoom adds its
 * images at the tile's zoom and the zoom above. Zooming in, the "from" image is the one of the
 * zoom below; when the atlas lacks it, MapLibre draws the "to" image in its place, at twice its
 * size. When the atlas lacks the "to" image, MapLibre draws the "from" image in its place.
 * `background-pattern` reads the map's own pattern atlas, which holds every sprite image,
 * and a data-driven `fill-pattern` adds the images of three zooms per feature.
 */

import {EvaluationParameters} from '@maplibre-test/evaluation-parameters';
import {updatePatternPositionsInProgram} from '@maplibre-test/pattern-positions';
import {
  CrossFadedDataDrivenProperty,
  CrossFadedProperty,
  PropertyValue
} from '@maplibre-test/properties';
import {ZoomHistory} from '@maplibre-test/zoom-history';
import {latest} from '@maplibre/maplibre-gl-style-spec';
import {describe, expect, test} from 'vitest';
import {getFillPatternGroups} from '../src/fill-pattern';
import {getPatternCrossfade, PatternZoomHistory} from '../src/pattern-crossfade';
import type {SpriteAtlas} from '../src/sprite';

/** The pattern of the capture: checker below zoom 5, stripes from 5. */
const CAPTURE_PATTERN = ['step', ['zoom'], 'checker', 5, 'stripes'];

const FADE_DURATION = 300;

/** A frame: the zooms of the view, one per 16 ms frame from time 1000, then the time read. */
type Frame = {zooms: number[]; now: number};

/** The images drawn and how: the "from" image at `fromScale`, mixed into the "to" image by `t`. */
type DrawnCrossfade = {from: string; to: string; fromScale: number; t: number};

const SPRITE: SpriteAtlas = {
  id: 'default',
  image: {name: 'sprite'} as any,
  mapping: {
    checker: {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1},
    stripes: {x: 16, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1}
  }
};

function mapLibreHistory({zooms}: Frame): ZoomHistory {
  const history = new ZoomHistory();
  zooms.forEach((zoom, index) => history.update(zoom, 1000 + 16 * index));
  return history;
}

function mapLibreParameters(frame: Frame): EvaluationParameters {
  return new EvaluationParameters(frame.zooms[frame.zooms.length - 1], {
    now: frame.now,
    fadeDuration: FADE_DURATION,
    zoomHistory: mapLibreHistory(frame),
    transition: {}
  });
}

/**
 * What MapLibre GL JS draws for a `fill-pattern` or a `fill-extrusion-pattern` that depends only on
 * the zoom. `null`: nothing.
 */
function mapLibreFill(
  pattern: unknown,
  frame: Frame,
  propertyName: 'fill-pattern' | 'fill-extrusion-pattern' = 'fill-pattern'
): DrawnCrossfade | null {
  const property = new CrossFadedDataDrivenProperty(
    (latest as any)[propertyName === 'fill-pattern' ? 'paint_fill' : 'paint_fill-extrusion'][
      propertyName
    ],
    propertyName
  );
  const value = new PropertyValue(property, pattern, propertyName, {});
  const zoom = frame.zooms[frame.zooms.length - 1];
  // The worker's evaluation at the tile's zoom, with a new zoom history.
  const tileImages = property
    .possiblyEvaluate(value, new EvaluationParameters(Math.floor(zoom)))
    .constantOr(null)!;
  const patternPositions: Record<string, {name: string}> = {};
  for (const image of [tileImages.from, tileImages.to]) {
    // The atlas holds only the images that the sprite has.
    if (SPRITE.mapping[image.toString()]) {
      patternPositions[image.toString()] = {name: image.toString()};
    }
  }
  const parameters = mapLibreParameters(frame);
  const image = property.possiblyEvaluate(value, parameters).constantOr(null);
  let drawn: {from: string; to: string} | null = null;
  updatePatternPositionsInProgram(
    {
      setConstantPatternPositions: (to: any, from: any) => {
        drawn = {from: from.name, to: to.name};
      }
    },
    propertyName,
    image,
    {imageAtlas: {patternPositions}},
    {getPaintProperty: () => pattern}
  );
  const {fromScale, t} = parameters.getCrossfadeParameters();
  return drawn && {...(drawn as {from: string; to: string}), fromScale, t};
}

/** What MapLibre GL JS draws for `background-pattern`: every image is in the map's atlas. */
function mapLibreBackground(pattern: unknown, frame: Frame): DrawnCrossfade {
  const property = new CrossFadedProperty(
    (latest as any).paint_background['background-pattern'],
    'background-pattern'
  );
  const value = new PropertyValue(property, pattern, 'background-pattern', {});
  const parameters = mapLibreParameters(frame);
  const {from, to} = property.possiblyEvaluate(value, parameters);
  const {fromScale, t} = parameters.getCrossfadeParameters();
  return {from: from.toString(), to: to.toString(), fromScale, t};
}

/** What `BasemapLayer` draws for one patterned style layer. `null`: nothing. */
function basemapLayer(
  pattern: unknown,
  frame: Frame,
  propertyName: 'fill-pattern' | 'background-pattern' | 'fill-extrusion-pattern' = 'fill-pattern'
): DrawnCrossfade | null {
  const history = new PatternZoomHistory();
  frame.zooms.forEach((zoom, index) => history.update(zoom, 1000 + 16 * index));
  const zoom = frame.zooms[frame.zooms.length - 1];
  const [group] = getFillPatternGroups(
    [{}],
    {paint: {[propertyName]: pattern}},
    zoom,
    [SPRITE],
    propertyName
  );
  if (!group) {
    return null;
  }
  const {zoomIn, fromScale, t} = getPatternCrossfade(zoom, history, frame.now, FADE_DURATION);
  const fade = group.getFillPatternFade;
  return {
    from: (zoomIn ? fade.zoomIn : fade.zoomOut) as string,
    to: group.getFillPattern as string,
    fromScale,
    t
  };
}

function expectSameDraw(actual: DrawnCrossfade | null, expected: DrawnCrossfade | null): void {
  expect(actual && {...actual, t: undefined}).toEqual(expected && {...expected, t: undefined});
  expect(actual?.t ?? 1).toBeCloseTo(expected?.t ?? 1, 10);
}

/** The capture: zoom animated from 4.9 to 5.4, the frame read 115 ms after the last change. */
const ZOOM_IN: Frame = {zooms: [4.9, 5.0999, 5.2999, 5.4], now: 1048 + 115};
const ZOOM_OUT: Frame = {zooms: [5.4, 5.2, 5.0, 4.9], now: 1048 + 115};

describe('pattern cross-fade against MapLibre GL JS', () => {
  test('the capture: zooming in, MapLibre draws stripes at two sizes, no checker', () => {
    const reference = mapLibreFill(CAPTURE_PATTERN, ZOOM_IN);
    // Crossed 5 at 1016 ms: 147 of 300 ms, so t = 0.4 + 0.6 * 0.49.
    expect(reference).toMatchObject({from: 'stripes', to: 'stripes', fromScale: 2});
    expect(reference?.t).toBeCloseTo(0.4 + 0.6 * (147 / 300), 10);
    expectSameDraw(basemapLayer(CAPTURE_PATTERN, ZOOM_IN), reference);
  });

  test('at each phase of zooming in, both draw the same images and mix', () => {
    for (const now of [1048, 1100, 1200, 1316, 2000]) {
      for (const zooms of [[4.9, 5.0, 5.4], [4.9, 5.4, 5.7], [4.2, 4.9]]) {
        const frame = {zooms, now};
        expectSameDraw(basemapLayer(CAPTURE_PATTERN, frame), mapLibreFill(CAPTURE_PATTERN, frame));
      }
    }
  });

  test('zooming out, both mix checker with stripes at half their size', () => {
    const reference = mapLibreFill(CAPTURE_PATTERN, ZOOM_OUT);
    // Crossed 5 going down at 1048 ms: 115 of 300 ms, t = 1 - (1 - 0.383) * 0.9.
    expect(reference).toMatchObject({from: 'stripes', to: 'checker', fromScale: 0.5});
    expect(reference?.t).toBeCloseTo(1 - (1 - 115 / 300) * 0.9, 10);
    expectSameDraw(basemapLayer(CAPTURE_PATTERN, ZOOM_OUT), reference);
  });

  // `BasemapLayer` draws an extrusion with the "to" image only.
  test('an extrusion selects the same images as a fill', () => {
    const property = 'fill-extrusion-pattern';
    for (const pattern of [CAPTURE_PATTERN, ['step', ['zoom'], 'checker', 5, 'stripes', 6, 'checker']]) {
      for (const frame of [ZOOM_IN, ZOOM_OUT]) {
        const reference = mapLibreFill(pattern, frame, property);
        expect(reference).toEqual(mapLibreFill(pattern, frame));
        expectSameDraw(basemapLayer(pattern, frame, property), reference);
      }
    }
  });

  test('a fill whose next zoom has the image of the zoom below fades from it', () => {
    // MapLibre's tile atlas holds the images of zooms 5 and 6: checker is one of them.
    const pattern = ['step', ['zoom'], 'checker', 5, 'stripes', 6, 'checker'];
    const reference = mapLibreFill(pattern, ZOOM_IN);
    expect(reference).toMatchObject({from: 'checker', to: 'stripes'});
    expectSameDraw(basemapLayer(pattern, ZOOM_IN), reference);
  });

  describe('an image that is not in the sprite', () => {
    /** The view stays at an integer zoom, comes from the zoom above, and stands after the fade. */
    const FRAMES: Frame[] = [
      {zooms: [5], now: 2000},
      {zooms: [6.2, 5.9, 5.4], now: 1048 + 115},
      {zooms: [6.2, 5.4], now: 2000}
    ];

    test.each(['fill-pattern', 'fill-extrusion-pattern'] as const)(
      '%s draws the image of the zoom above in its place',
      propertyName => {
        const pattern = ['step', ['zoom'], 'checker', 5, 'missing', 6, 'stripes'];
        for (const frame of FRAMES) {
          const reference = mapLibreFill(pattern, frame, propertyName);
          expect(reference).toMatchObject({from: 'stripes', to: 'stripes', fromScale: 0.5});
          expectSameDraw(basemapLayer(pattern, frame, propertyName), reference);
        }
      }
    );

    test('zooming in, a fill draws the image of the zoom above, when it is also that of the zoom below', () => {
      const pattern = ['step', ['zoom'], 'checker', 5, 'missing', 6, 'checker'];
      const reference = mapLibreFill(pattern, ZOOM_IN);
      expect(reference).toMatchObject({from: 'checker', to: 'checker', fromScale: 2});
      expectSameDraw(basemapLayer(pattern, ZOOM_IN), reference);
    });

    test('after a zoom in, only BasemapLayer draws the image of the zoom above', () => {
      const pattern = ['step', ['zoom'], 'checker', 5, 'missing', 6, 'stripes'];
      // A first view between two integer zooms is as a view after a zoom in.
      for (const frame of [ZOOM_IN, {zooms: [5.4], now: 2000}]) {
        expect(mapLibreFill(pattern, frame)).toBe(null);
        expect(basemapLayer(pattern, frame)).toMatchObject({from: 'stripes', to: 'stripes'});
      }
    });

    test('a fill draws nothing without an image of the zoom above', () => {
      const pattern = ['step', ['zoom'], 'checker', 5, 'missing', 6, 'missing too'];
      for (const frame of FRAMES) {
        const reference = mapLibreFill(pattern, frame);
        expect(reference).toBe(null);
        expectSameDraw(basemapLayer(pattern, frame), reference);
      }
    });
  });

  test('background-pattern fades from the image of the zoom below', () => {
    const reference = mapLibreBackground(CAPTURE_PATTERN, ZOOM_IN);
    expect(reference).toMatchObject({from: 'checker', to: 'stripes', fromScale: 2});
    expectSameDraw(basemapLayer(CAPTURE_PATTERN, ZOOM_IN, 'background-pattern'), reference);
    expectSameDraw(
      basemapLayer(CAPTURE_PATTERN, ZOOM_OUT, 'background-pattern'),
      mapLibreBackground(CAPTURE_PATTERN, ZOOM_OUT)
    );
  });
});
