// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {getFillPatternGroups, getFillPatternProps} from '../src/fill-pattern';
import {
  PatternZoomHistory,
  getLayerFade,
  getPatternCrossfade,
  getPatternFadeTimeFactor,
  getPatternZoomHistory,
  getViewCrossfade,
  isFadeRunning
} from '../src/pattern-crossfade';
import type {SpriteAtlas, SpriteIconMappingEntry} from '../src/sprite';

/** The history of a view that moved through `zooms`, one every `step` milliseconds from 1000. */
function historyOf(zooms: number[], step = 0): PatternZoomHistory {
  const history = new PatternZoomHistory();
  zooms.forEach((zoom, index) => history.update(zoom, 1000 + index * step));
  return history;
}

/** The cross-fade at the last of `zooms`, `elapsed` ms after the last update at time 1000. */
function crossfadeAfter(zooms: number[], elapsed = 0) {
  const history = historyOf(zooms);
  return getPatternCrossfade(zooms[zooms.length - 1], history, 1000 + elapsed, 300);
}

describe('pattern cross-fade', () => {
  test('a pass with another zoom does not start the fade of its view again', () => {
    // The texture of a terrain has the id of the view.
    const view = {id: 'map', zoom: 5.4};
    const context: any = {layerManager: {getViewports: () => [{id: 'other', zoom: 9}, view]}};
    for (const viewport of [{id: 'map', zoom: 6}, view, {id: 'map', zoom: 6}, view]) {
      context.viewport = viewport;
      const layer: any = {context, state: {}};
      expect(getViewCrossfade(layer, {}, 1000, 300)).toMatchObject({zoom: 5.4, t: 1, timeFactor: 1});
    }
  });

  test('a first view starts faded in, as if it crossed its integer zoom at time 0', () => {
    const history = historyOf([5.4]);
    expect(history.lastIntegerZoom).toBe(5);
    expect(history.lastIntegerZoomTime).toBe(0);
    expect(getPatternCrossfade(5.4, history, 1000, 300)).toEqual({
      zoomIn: true,
      fromScale: 2,
      toScale: 1,
      t: 1,
      timeFactor: 1
    });
    // Less than the fade duration after time 0, the fade is still on.
    expect(getPatternCrossfade(5.4, history, 150, 300).t).toBeCloseTo(0.4 + 0.6 * 0.5, 10);
  });

  test('zooming in through 5.0, 5.4 and 5.9: fades from the zoom 4 image at twice its size', () => {
    // At the integer zoom itself the "to" image shows alone.
    expect(crossfadeAfter([4.8, 5.0])).toMatchObject({zoomIn: false, fromScale: 0.5, t: 1});
    // Just after the crossing, the share of the "to" image is the zoom's fraction.
    const at54 = crossfadeAfter([4.8, 5.0, 5.4]);
    expect(at54).toMatchObject({zoomIn: true, fromScale: 2, toScale: 1, timeFactor: 0});
    expect(at54.t).toBeCloseTo(0.4, 10);
    expect(crossfadeAfter([4.8, 5.0, 5.4, 5.9]).t).toBeCloseTo(0.9, 10);
    // Time raises it toward 1: 100 of 300 ms, a third of the rest.
    expect(crossfadeAfter([4.8, 5.4], 100).t).toBeCloseTo(0.4 + 0.6 / 3, 10);
    expect(crossfadeAfter([4.8, 5.9], 100).t).toBeCloseTo(0.9 + 0.1 / 3, 10);
    expect(crossfadeAfter([4.8, 5.4], 300)).toMatchObject({t: 1, timeFactor: 1});
  });

  test('zooming out through 5.9, 5.4 and 5.0: fades from the zoom 6 image at half its size', () => {
    const at59 = crossfadeAfter([6.2, 5.9]);
    expect(at59).toMatchObject({zoomIn: false, fromScale: 0.5, toScale: 1, timeFactor: 0});
    expect(at59.t).toBeCloseTo(0.1, 10);
    expect(crossfadeAfter([6.2, 5.9, 5.4]).t).toBeCloseTo(0.6, 10);
    expect(crossfadeAfter([6.2, 5.9, 5.4, 5.0]).t).toBe(1);
    expect(crossfadeAfter([6.2, 5.4], 150).t).toBeCloseTo(1 - 0.5 * 0.4, 10);
  });

  test('the last integer zoom crossed decides the direction, not the last move', () => {
    // In at 5, then out within zoom 5: still fading from the zoom 4 image.
    const history = historyOf([4.8, 5.6, 5.3], 10);
    expect(history.lastIntegerZoom).toBe(5);
    expect(history.lastIntegerZoomTime).toBe(1010);
    const fade = getPatternCrossfade(5.3, history, 1020, 300);
    expect(fade.zoomIn).toBe(true);
    expect(fade.t).toBeCloseTo(0.3 + 0.7 * (10 / 300), 10);
    // Out across 5 then 4 at once: the last integer zoom crossed is 5 (4 + 1).
    const out = historyOf([5.2, 3.7], 10);
    expect(out.lastIntegerZoom).toBe(4);
    expect(historyOf([5.2, 4.7]).lastIntegerZoom).toBe(5);
  });

  test('mixes the pattern of a layer that waits for a new integer zoom', () => {
    const history = new PatternZoomHistory();
    const getFade = (zoom: number, layerZoom: number, now = 1000) => {
      history.update(zoom, 1000);
      return getLayerFade(zoom, layerZoom, getPatternCrossfade(zoom, history, now));
    };
    getFade(4.9, 4);
    // The new pattern, and that of the old zoom at twice its size.
    expect(getFade(5.25, 5)).toEqual({fromScale: 2, share: 0.25});
    // The same mix from the pattern of the old zoom: the new one is half as large.
    expect(getFade(5.25, 4)).toEqual({fromScale: 0.5, share: 0.75});
    expect(getFade(5.25, 4, 2000)).toEqual({fromScale: 0.5, share: 0});
    // The old pattern is too large after a larger step.
    expect(getFade(6.25, 4)).toEqual({fromScale: 0.25, share: 0});
    getFade(6.1, 6);
    expect(getFade(5.75, 5)).toEqual({fromScale: 0.5, share: 0.25});
    expect(getFade(5.75, 6)).toEqual({fromScale: 2, share: 0.75});
  });

  test('runs until its time is over, and not at an integer zoom', () => {
    expect(isFadeRunning(crossfadeAfter([4.8, 5.4]))).toBe(true);
    expect(isFadeRunning(crossfadeAfter([6.2, 5.4], 299))).toBe(true);
    expect(isFadeRunning(crossfadeAfter([4.8, 5.4], 300))).toBe(false);
    expect(isFadeRunning(crossfadeAfter([4.8, 5]))).toBe(false);
    expect(isFadeRunning(crossfadeAfter([5.2, 5]))).toBe(false);
  });

  test('a fade duration of 0 shows the "to" image at once', () => {
    const history = historyOf([4.8, 5.4]);
    expect(getPatternFadeTimeFactor(history, 1000, 0)).toBe(1);
    expect(getPatternCrossfade(5.4, history, 1000, 0).t).toBe(1);
  });

  test('keeps one history per deck and view', () => {
    const deck = {};
    expect(getPatternZoomHistory(deck, 'main')).toBe(getPatternZoomHistory(deck, 'main'));
    expect(getPatternZoomHistory(deck, 'minimap')).not.toBe(getPatternZoomHistory(deck, 'main'));
    expect(getPatternZoomHistory({}, 'main')).not.toBe(getPatternZoomHistory(deck, 'main'));
  });
});

function entry(pixelRatio = 1): SpriteIconMappingEntry {
  return {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio};
}

const SPRITE: SpriteAtlas = {
  id: 'default',
  image: {name: 'default image'} as any,
  mapping: {red: entry(), blue: entry(), green: entry(2)}
};
const OTHER_SPRITE: SpriteAtlas = {
  id: 'other',
  image: {name: 'other image'} as any,
  mapping: {elsewhere: entry()}
};
/** Red below zoom 5, blue from 5 and green from 6. */
const STEPPED = ['step', ['zoom'], 'red', 5, 'blue', 6, 'green'];

function layer(pattern: unknown) {
  return {paint: {'fill-pattern': pattern}};
}

describe('pattern cross-fade images', () => {
  test('the "from" images are evaluated one integer zoom below and above', () => {
    // Red below zoom 5, blue from 5, red again from 6: MapLibre GL JS's tile atlas holds red.
    const pattern = ['step', ['zoom'], 'red', 5, 'blue', 6, 'red'];
    for (const zoom of [5.0, 5.4, 5.9]) {
      const [group] = getFillPatternGroups([{}], layer(pattern), zoom, [SPRITE]);
      expect(group.getFillPattern).toBe('blue');
      expect(group.getFillPatternFade).toEqual({zoomIn: 'red', zoomOut: 'red', scales: [1, 1]});
      expect(group.names).toEqual(['blue', 'red']);
    }
    // Background patterns, which MapLibre draws from the map's atlas of every image.
    for (const zoom of [5.0, 5.4, 5.9]) {
      const [group] = getFillPatternGroups(
        [{}],
        {paint: {'background-pattern': STEPPED}},
        zoom,
        [SPRITE],
        'background-pattern'
      );
      expect(group.getFillPattern).toBe('blue');
      expect(group.getFillPatternFade.zoomIn).toBe('red');
      expect(group.getFillPatternFade.zoomOut).toBe('green');
      // Green's pixel ratio is 2: drawn at half the size relative to blue's scale.
      expect(group.getFillPatternFade.scales).toEqual([1, 0.5]);
      expect(group.names).toEqual(['blue', 'green', 'red']);
      const props = getFillPatternProps(group, zoom);
      expect(props.getFillPatternFadeIn).toBe('red');
      expect(props.getFillPatternFadeOut).toBe('green');
      expect(props.getFillPatternFadeTransform).toEqual([1, 0.5, 0, 0]);
    }
  });

  test('a fill that depends only on the zoom fades in from the "to" image, as MapLibre draws it', () => {
    // MapLibre GL JS's tile atlas holds blue and green, not red: zooming in, blue at two sizes.
    const [group] = getFillPatternGroups([{}], layer(STEPPED), 5.4, [SPRITE]);
    expect(group.getFillPattern).toBe('blue');
    expect(group.getFillPatternFade).toEqual({zoomIn: 'blue', zoomOut: 'green', scales: [1, 0.5]});
    expect(group.names).toEqual(['blue', 'green']);
  });

  test('a new zoom step reuses the atlas of the three images', () => {
    const atlasAt = (zoom: number) => {
      const [group] = getFillPatternGroups([{}], layer(STEPPED), zoom, [SPRITE]);
      getFillPatternProps(group, zoom);
      return group.patternAtlas;
    };
    expect(atlasAt(5.25)).toBe(atlasAt(5.5));
  });

  test('a constant pattern fades from itself', () => {
    const [group] = getFillPatternGroups([{}], layer('blue'), 5.4, [SPRITE]);
    expect(group.getFillPatternFade).toEqual({zoomIn: 'blue', zoomOut: 'blue', scales: [1, 1]});
    expect(group.names).toEqual(['blue']);
  });

  test('per feature, each feature takes its own "from" images', () => {
    const features = [{properties: {kind: 'a'}}, {properties: {kind: 'b'}}];
    const pattern = [
      'step',
      ['zoom'],
      ['match', ['get', 'kind'], 'a', 'red', 'blue'],
      5,
      'blue',
      6,
      ['match', ['get', 'kind'], 'a', 'green', 'red']
    ];
    const [group] = getFillPatternGroups(features, layer(pattern), 5.4, [SPRITE]);
    const {zoomIn, zoomOut, scales} = group.getFillPatternFade as any;
    expect(features.map(zoomIn)).toEqual(['red', 'blue']);
    expect(features.map(zoomOut)).toEqual(['green', 'red']);
    expect(features.map(scales)).toEqual([
      [1, 0.5],
      [1, 1]
    ]);
    expect(group.names).toEqual(['blue', 'green', 'red']);
  });

  describe('the rows start at the top of the world, as in MapLibre GL JS', () => {
    const SPRITE_OF_HEIGHTS: SpriteAtlas = {
      ...SPRITE,
      mapping: {
        low: {...entry(), height: 15},
        high: {...entry(), height: 21},
        sharp: {...entry(2), height: 34}
      }
    };
    /** The images of the features with an `a` of 1. The other features have `low` at each zoom. */
    const PATTERN = ['step', ['zoom'], 'low', 5, 'high', 6, 'sharp'];
    const PATTERN_BY_FEATURE = PATTERN.map((image, index) =>
      image === 'high' || image === 'sharp' ? ['match', ['get', 'a'], 1, image, 'low'] : PATTERN[index]
    );
    /** The repeats of an image between the top and the bottom of the world, without the whole ones. */
    const getRemainder = (rows: number, height: number) => (rows / height) % 1;

    test.each(['fill-pattern', 'background-pattern', 'fill-extrusion-pattern'] as const)('%s', property => {
      // The world is 16,384 pixels high at zoom 5.
      const world = 512 * 2 ** 5;
      const paint = {[property]: property === 'background-pattern' ? PATTERN : PATTERN_BY_FEATURE};
      const features = [{properties: {a: 1}}, {properties: {a: 2}}];
      const getProps = (zoom: number) =>
        getFillPatternProps(
          getFillPatternGroups(features, {paint}, zoom, [SPRITE_OF_HEIGHTS], property)[0],
          zoom
        );
      const read = (value: any, feature: any) => (typeof value === 'function' ? value(feature) : value);
      for (const zoom of [5, 5.75]) {
        const {getFillPatternOffset, getFillPatternFadeTransform} = getProps(zoom);
        const [x, y] = read(getFillPatternOffset, features[0]);
        expect(x).toBe(0);
        expect(y).toBeCloseTo(getRemainder(world, 21), 10);
        const [zoomIn, zoomOut, inOffset, outOffset] = read(getFillPatternFadeTransform, features[0]);
        expect([zoomIn, zoomOut]).toEqual([1, 0.5]);
        // Drawn at twice its size, and a sprite of 2 pixels per CSS pixel at half its size
        expect(inOffset).toBeCloseTo(getRemainder(world, 15 * 2), 10);
        expect(outOffset).toBeCloseTo(getRemainder(world * 2, 34 * 0.5), 10);
      }
      // The offsets of the next integer zoom, and of the other feature
      const next = getProps(6);
      expect(read(next.getFillPatternOffset, features[0])[1]).toBeCloseTo(getRemainder(world * 2 * 2, 34), 10);
      if (property !== 'background-pattern') {
        expect(read(next.getFillPatternOffset, features[1])[1]).toBeCloseTo(getRemainder(world * 2, 15), 10);
      }
    });

    test('one image for all features gives constant offsets', () => {
      const [group] = getFillPatternGroups([{}, {}], layer('high'), 5, [SPRITE_OF_HEIGHTS]);
      const {getFillPatternOffset, getFillPatternFadeTransform} = getFillPatternProps(group, 5);
      expect(getFillPatternOffset).toEqual([0, expect.closeTo(getRemainder(512 * 32, 21), 10)]);
      expect(getFillPatternFadeTransform).toEqual([
        1,
        1,
        expect.closeTo(getRemainder(512 * 32, 42), 10),
        expect.closeTo(getRemainder(512 * 32, 10.5), 10)
      ]);
    });
  });

  test('a "from" image missing, or in another sprite, falls back to the "to" image', () => {
    const pattern = ['step', ['zoom'], 'other:elsewhere', 5, 'blue', 6, 'nowhere'];
    const [group] = getFillPatternGroups([{}], layer(pattern), 5.4, [SPRITE, OTHER_SPRITE]);
    expect(group.getFillPatternFade).toEqual({zoomIn: 'blue', zoomOut: 'blue', scales: [1, 1]});
  });

  describe('an image that is in no sprite', () => {
    const getGroups = (
      propertyName: 'fill-pattern' | 'line-pattern' | 'background-pattern' | 'fill-extrusion-pattern',
      pattern: unknown,
      zoom = 5.4
    ) =>
      getFillPatternGroups(
        [{properties: {kind: 'a'}}],
        {paint: {[propertyName]: pattern}},
        zoom,
        [SPRITE, OTHER_SPRITE],
        propertyName
      );
    const MISSING = ['step', ['zoom'], 'red', 5, 'nowhere', 6, 'other:elsewhere'];

    test.each(['fill-pattern', 'fill-extrusion-pattern'] as const)(
      '%s that depends only on the zoom draws the image of the zoom above, from its sprite',
      propertyName => {
        const [group] = getGroups(propertyName, MISSING);
        expect(group.atlas).toBe(OTHER_SPRITE);
        expect(group.getFillPattern).toBe('elsewhere');
        expect(group.getFillPatternFade).toEqual({
          zoomIn: 'elsewhere',
          zoomOut: 'elsewhere',
          scales: [1, 1]
        });
        expect(group.names).toEqual(['elsewhere']);
        // At the zoom of the image itself, it is the image of the style
        expect(getGroups(propertyName, MISSING, 6)[0].getFillPattern).toBe('elsewhere');
      }
    );

    test('nothing is drawn for a pattern without a name at this zoom', () => {
      expect(getGroups('fill-pattern', ['step', ['zoom'], 'red', 5, '', 6, 'green'])).toEqual([]);
    });

    test('line-pattern, background-pattern and values from the data draw nothing, as in MapLibre', () => {
      expect(getGroups('line-pattern', MISSING)).toEqual([]);
      expect(getGroups('background-pattern', MISSING)).toEqual([]);
      const byFeature = MISSING.map(value =>
        ['red', 'nowhere', 'other:elsewhere'].includes(value as string)
          ? ['match', ['get', 'kind'], 'a', value, 'blue']
          : value
      );
      expect(getGroups('fill-pattern', byFeature)).toEqual([]);
      expect(getGroups('fill-extrusion-pattern', byFeature)).toEqual([]);
    });
  });
});
