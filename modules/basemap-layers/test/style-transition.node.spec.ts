// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test, vi} from 'vitest';
import {LayerManager, log, WebMercatorViewport} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapSkyLayer} from '../src/atmosphere-layer';
import {BasemapLayer} from '../src/basemap-layer';
import {getBasemapLayers} from '../src/index.ts';
import {getLineDash} from '../src/line-dash-extension';
import {
  createGlobalStateCache,
  getStyleWithGlobalState,
  type BasemapGlobalState
} from '../src/global-state';
import {
  evaluateStyleLight,
  evaluateStyleSky,
  getCompiledStyleProperty,
  getStylePropertyReference
} from '../src/style-expression';
import {
  easeTransition,
  getTransitionOptions,
  interpolateStyleValue,
  StyleTransitions
} from '../src/style-transition';
import type {ResolvedBasemapStyle, ResolvedBasemapStyleLayer} from '../src/style-resolver';

/** A resolved style of one layer, with the root `transition` if one is given. */
function styleOf(layer: Partial<ResolvedBasemapStyleLayer>, transition?: unknown): ResolvedBasemapStyle {
  return {
    version: 8,
    sources: {},
    layers: [{id: 'water', type: 'fill', source: 'tiles', ...layer} as ResolvedBasemapStyleLayer],
    ...(transition ? {transition} : {})
  } as ResolvedBasemapStyle;
}

/** The paint value of `name` that `transitions` draws at `now`. */
function drawnPaint(
  transitions: StyleTransitions,
  style: ResolvedBasemapStyle,
  name: string,
  now: number,
  zoom = 10
): unknown {
  return transitions.apply(style, zoom, now).layers[0].paint?.[name];
}

/** The transitions of a change from `from` to `to` at time 1000. */
function startTransition(from: ResolvedBasemapStyle, to: ResolvedBasemapStyle): StyleTransitions {
  const transitions = new StyleTransitions();
  transitions.apply(from, 10, 0);
  transitions.apply(to, 10, 1000);
  return transitions;
}

describe('easeTransition', () => {
  test('eases in and out on a cubic curve', () => {
    expect(easeTransition(-1)).toBe(0);
    expect(easeTransition(0)).toBe(0);
    expect(easeTransition(0.25)).toBeCloseTo(0.0625);
    expect(easeTransition(0.5)).toBeCloseTo(0.5);
    expect(easeTransition(0.75)).toBeCloseTo(0.9375);
    expect(easeTransition(1)).toBe(1);
    expect(easeTransition(2)).toBe(1);
  });
});

describe('getTransitionOptions', () => {
  const paint = {'fill-color-transition': {duration: 50}};

  test('is 300 ms with no delay without a transition', () => {
    expect(getTransitionOptions(undefined, undefined, 'fill-color')).toEqual({
      duration: 300,
      delay: 0
    });
  });

  test("takes the style's transition, then the property's, field by field", () => {
    expect(getTransitionOptions({duration: 500, delay: 20}, paint, 'fill-opacity')).toEqual({
      duration: 500,
      delay: 20
    });
    expect(getTransitionOptions({duration: 500, delay: 20}, paint, 'fill-color')).toEqual({
      duration: 50,
      delay: 20
    });
  });

  test('ignores a value that is not a number of 0 or more', () => {
    expect(getTransitionOptions({duration: -1, delay: '5'}, paint, 'fill-opacity')).toEqual({
      duration: 300,
      delay: 0
    });
  });
});

describe('interpolateStyleValue', () => {
  const interpolate = (propertyName: string, from: unknown, to: unknown, t: number) =>
    interpolateStyleValue(getStylePropertyReference(propertyName), from, to, t);

  test('interpolates numbers, colors and number arrays linearly', () => {
    expect(interpolate('fill-opacity', 0, 1, 0.25)).toBe(0.25);
    // Colors interpolate in RGB with alpha not premultiplied, as MapLibre GL JS does.
    expect(interpolate('fill-color', [255, 0, 0, 1], [0, 0, 255, 0.5], 0.5)).toEqual([
      127.5, 0, 127.5, 0.75
    ]);
    expect(interpolate('fill-translate', [0, 0], [10, -4], 0.5)).toEqual([5, -2]);
    // A list of colors interpolates color by color.
    const from = [[255, 0, 0, 1], [0, 0, 0, 1]];
    const to = [[0, 0, 255, 1], [0, 0, 0, 0]];
    expect(interpolate('hillshade-shadow-color', from, to, 0.5)).toEqual([
      [127.5, 0, 127.5, 1],
      [0, 0, 0, 0.5]
    ]);
  });

  test('gives the new value for an array of another length, as MapLibre GL JS does', () => {
    const [red, blue] = [
      [255, 0, 0, 1],
      [0, 0, 255, 1]
    ];
    expect(interpolate('hillshade-shadow-color', [red], [blue, red], 0.5)).toEqual([blue, red]);
    expect(interpolate('hillshade-shadow-color', [blue, red], [red], 0.5)).toEqual([red]);
  });

  test('does not interpolate other values', () => {
    expect(interpolate('fill-pattern', 'a', 'b', 0.5)).toBeUndefined();
    expect(interpolate('fill-opacity', undefined, 1, 0.5)).toBeUndefined();
    // MapLibre GL JS does not interpolate a cross-faded property in a transition.
    expect(interpolate('line-dasharray', [2, 2], [4, 1], 0.5)).toBeUndefined();
  });
});

describe('StyleTransitions', () => {
  const red = styleOf({paint: {'fill-color': '#ff0000'}});
  const blue = styleOf({paint: {'fill-color': '#0000ff'}});

  test('draws a style without transitions as it is', () => {
    const transitions = new StyleTransitions();
    expect(transitions.apply(red, 10, 0)).toBe(red);
    expect(transitions.isActive).toBe(false);
  });

  test('eases a changed color over 300 ms, and then draws the new value', () => {
    const transitions = startTransition(red, blue);
    expect(transitions.isActive).toBe(true);
    expect(drawnPaint(transitions, blue, 'fill-color', 1000)).toBe('rgba(255,0,0,1)');
    // Half way, the eased value is also half way.
    expect(drawnPaint(transitions, blue, 'fill-color', 1150)).toBe('rgba(128,0,128,1)');
    // A quarter of the time is 1/16 of the way.
    expect(drawnPaint(transitions, blue, 'fill-color', 1075)).toBe('rgba(239,0,16,1)');
    expect(transitions.isActive).toBe(true);
    expect(drawnPaint(transitions, blue, 'fill-color', 1300)).toBe('#0000ff');
    expect(transitions.isActive).toBe(false);
  });

  test('draws one copy of the layer for the whole transition, and after it', () => {
    const transitions = startTransition(red, blue);
    const first = transitions.apply(blue, 10, 1100);
    const second = transitions.apply(blue, 10, 1200);
    expect(second).not.toBe(first);
    expect(second.layers[0]).toBe(first.layers[0]);
    expect(second.layers[0]).not.toBe(blue.layers[0]);
    expect(second.sources).toBe(blue.sources);
    const done = transitions.apply(blue, 10, 1400);
    expect(done.layers[0]).toBe(first.layers[0]);
    expect(done.layers[0].paint).toBe(blue.layers[0].paint);
    // With no transition left, the same style gives the same drawn style.
    expect(transitions.apply(blue, 10, 1500)).toBe(done);
  });

  test('waits for the delay, and takes the root and the property options', () => {
    const delayed = styleOf(
      {paint: {'fill-color': '#0000ff', 'fill-color-transition': {duration: 100}}},
      {duration: 1000, delay: 50}
    );
    const transitions = startTransition(red, delayed);
    expect(drawnPaint(transitions, delayed, 'fill-color', 1049)).toBe('#ff0000');
    expect(drawnPaint(transitions, delayed, 'fill-color', 1100)).toBe('rgba(128,0,128,1)');
    expect(drawnPaint(transitions, delayed, 'fill-color', 1150)).toBe('#0000ff');
  });

  test('applies a change at once with a duration and a delay of 0', () => {
    const instant = styleOf({paint: {'fill-color': '#0000ff'}}, {duration: 0});
    const transitions = startTransition(red, instant);
    expect(transitions.isActive).toBe(false);
    expect(transitions.apply(instant, 10, 1000)).toBe(instant);
  });

  test('keeps the RGB of a transparent color, as MapLibre GL JS does', () => {
    const transparent = styleOf({paint: {'fill-color': 'rgba(255, 0, 0, 0)'}});
    const fadeIn = startTransition(transparent, red);
    expect(drawnPaint(fadeIn, red, 'fill-color', 1150)).toBe('rgba(255,0,0,0.5)');
    const fadeOut = startTransition(blue, transparent);
    expect(drawnPaint(fadeOut, transparent, 'fill-color', 1150)).toBe('rgba(128,0,128,0.5)');
    // The keyword is a transparent black.
    const none = styleOf({paint: {'fill-color': 'transparent'}});
    expect(drawnPaint(startTransition(none, red), red, 'fill-color', 1150)).toBe('rgba(128,0,0,0.5)');
  });

  test('draws an outline without its own color during a change from or to one', () => {
    // MapLibre GL JS draws the outline with the color of the fill then.
    const none = styleOf({paint: {'fill-color': '#0000ff'}});
    const [outlined, perFeature] = ['#ff0000', ['get', 'outline']].map(color =>
      styleOf({paint: {'fill-color': '#0000ff', 'fill-outline-color': color}}, {delay: 100})
    );
    const outline = (transitions: StyleTransitions, style: ResolvedBasemapStyle, now: number) =>
      drawnPaint(transitions, style, 'fill-outline-color', now);
    const toOutline = startTransition(none, outlined);
    expect(outline(toOutline, outlined, 1399)).toBeUndefined();
    expect(outline(toOutline, outlined, 1400)).toBe('#ff0000');
    const delayed = {...none, transition: {delay: 100}};
    const fromOutline = startTransition(outlined, delayed);
    expect(outline(fromOutline, delayed, 1099)).toBe('#ff0000');
    expect(outline(fromOutline, delayed, 1100)).toBeUndefined();
    expect(fromOutline.isActive).toBe(true);
    // A per-feature color stays until the end.
    expect(outline(startTransition(perFeature, none), none, 1299)).toEqual(['get', 'outline']);
  });

  test('eases a hillshade color, and each color of a list of the same length', () => {
    const [one, two, three] = ['#ff0000', ['#0000ff', '#000000'], ['#00ff00', '#ffffff']].map(value =>
      styleOf({type: 'hillshade', paint: {'hillshade-highlight-color': value}})
    );
    const drawnColors = (transitions: StyleTransitions, style: ResolvedBasemapStyle, now: number) =>
      getCompiledStyleProperty(
        transitions.apply(style, 10, now).layers[0],
        'hillshade-highlight-color'
      )?.evaluate(10);
    // The default is one white color.
    const none = styleOf({type: 'hillshade', paint: {}});
    expect(drawnColors(startTransition(none, one), one, 1150)).toEqual([[255, 128, 128, 1]]);
    expect(drawnColors(startTransition(two, three), three, 1150)).toEqual([
      [0, 128, 128, 1],
      [128, 128, 128, 1]
    ]);
    // Another number of colors draws at once.
    expect(drawnColors(startTransition(one, two), two, 1001)).toEqual([
      [0, 0, 255, 1],
      [0, 0, 0, 1]
    ]);
  });

  test('starts a new change from the value of the moment', () => {
    const transitions = startTransition(red, blue);
    expect(drawnPaint(transitions, blue, 'fill-color', 1150)).toBe('rgba(128,0,128,1)');
    const green = styleOf({paint: {'fill-color': '#00ff00'}});
    // The prior change goes on under the new one.
    expect(drawnPaint(transitions, green, 'fill-color', 1150)).toBe('rgba(128,0,128,1)');
    expect(drawnPaint(transitions, green, 'fill-color', 1300)).toBe('rgba(0,128,128,1)');
    expect(drawnPaint(transitions, green, 'fill-color', 1450)).toBe('#00ff00');
  });

  test('changes a value that does not interpolate at the end', () => {
    const from = styleOf({paint: {'fill-pattern': 'a'}});
    const to = styleOf({paint: {'fill-pattern': 'b'}});
    const transitions = startTransition(from, to);
    expect(drawnPaint(transitions, to, 'fill-pattern', 1299)).toBe('a');
    expect(drawnPaint(transitions, to, 'fill-pattern', 1300)).toBe('b');
  });

  test('changes a line-dasharray at the end, with no new dash patterns', () => {
    // MapLibre GL JS cross-fades a dash array only between zooms: a style transition shows the
    // prior pattern until its end.
    const from = styleOf({type: 'line', paint: {'line-dasharray': [2, 2]}});
    const to = styleOf({type: 'line', paint: {'line-dasharray': [4, 1]}});
    const transitions = startTransition(from, to);
    const rows = new Set<number>();
    for (let now = 1000; now <= 1300; now += 16) {
      rows.add(getLineDash(1, drawnPaint(transitions, to, 'line-dasharray', now))[1]);
    }
    expect(drawnPaint(transitions, to, 'line-dasharray', 1299)).toEqual([2, 2]);
    expect(drawnPaint(transitions, to, 'line-dasharray', 1300)).toEqual([4, 1]);
    rows.add(getLineDash(1, [4, 1])[1]);
    expect(rows).toEqual(new Set([getLineDash(1, [2, 2])[1], getLineDash(1, [4, 1])[1]]));
  });

  test('changes a property that the specification does not transition at once', () => {
    const from = styleOf({paint: {'fill-antialias': true}});
    const to = styleOf({paint: {'fill-antialias': false}});
    expect(startTransition(from, to).isActive).toBe(false);
  });

  test('changes to a per-feature value at once, and from one at the end', () => {
    const perFeature = styleOf({paint: {'fill-color': ['get', 'color']}});
    const toPerFeature = startTransition(red, perFeature);
    expect(drawnPaint(toPerFeature, perFeature, 'fill-color', 1000)).toEqual(['get', 'color']);
    expect(toPerFeature.isActive).toBe(false);

    const fromPerFeature = startTransition(perFeature, blue);
    expect(drawnPaint(fromPerFeature, blue, 'fill-color', 1150)).toEqual(['get', 'color']);
    expect(drawnPaint(fromPerFeature, blue, 'fill-color', 1300)).toBe('#0000ff');
  });

  test('interpolates from and to the default, and zoom values at the zoom', () => {
    const none = styleOf({paint: {}});
    const zoomed = styleOf({
      paint: {'fill-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 12, 0.5]}
    });
    const transitions = startTransition(none, zoomed);
    // From the default 1 to 0.25 at zoom 11.
    expect(drawnPaint(transitions, zoomed, 'fill-opacity', 1150, 11)).toBeCloseTo(0.625);
    const back = startTransition(zoomed, none);
    expect(drawnPaint(back, none, 'fill-opacity', 1150, 12)).toBeCloseTo(0.75);
    expect(drawnPaint(back, none, 'fill-opacity', 1300, 12)).toBeUndefined();
  });

  test('goes on when a style with the same values replaces the style', () => {
    const transitions = startTransition(red, blue);
    const same = structuredClone(blue);
    expect(drawnPaint(transitions, same, 'fill-color', 1150)).toBe('rgba(128,0,128,1)');
    expect(drawnPaint(transitions, same, 'fill-color', 1300)).toBe('#0000ff');
    expect(transitions.isActive).toBe(false);
  });

  test('has no transition for a new layer or a layer of another type', () => {
    const line = styleOf({type: 'line', paint: {'line-color': '#0000ff'}});
    expect(startTransition(red, line).isActive).toBe(false);
    const other = {...blue, layers: [{...blue.layers[0], id: 'other'}]};
    expect(startTransition(red, other).isActive).toBe(false);
  });

  test('has no transition for a layer with other data', () => {
    // MapLibre GL JS removes the layer and adds a new one.
    const {paint} = blue.layers[0];
    for (const data of [{source: 'other'}, {'source-layer': 'ocean'}]) {
      const other = styleOf({paint, ...data} as Partial<ResolvedBasemapStyleLayer>);
      const transitions = startTransition(red, other);
      expect(transitions.isActive).toBe(false);
      expect(drawnPaint(transitions, other, 'fill-color', 1000)).toBe('#0000ff');
    }
  });
});

describe('BasemapLayer transitions', () => {
  let manager: LayerManager | null = null;

  afterEach(() => {
    manager?.setLayers([]);
    manager?.finalize();
    manager = null;
  });

  /** A style of a background in `color`. */
  function backgroundStyle(color: string, transition?: unknown) {
    return {
      version: 8,
      sources: {},
      layers: [{id: 'background', type: 'background', paint: {'background-color': color}}],
      ...(transition ? {transition} : {})
    };
  }

  /**
   * Lets the style load settle, then applies the updates it asked for. A layer that asks for an
   * update at each frame gets 10 updates per step.
   */
  async function settle() {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      await new Promise(resolve => setTimeout(resolve, 0));
      for (let update = 0; update < 10 && manager!.needsUpdate(); update++) {
        manager!.updateLayers();
      }
    }
  }

  function getBasemap(): BasemapLayer {
    return manager!.getLayers({layerIds: ['basemap']})[0] as BasemapLayer;
  }

  /** The fill color of the background sublayer. */
  function backgroundColor(): number[] {
    const sublayer = getBasemap().getSubLayers()[0];
    return [...(sublayer.props as any).getFillColor];
  }

  test('updates at each frame while a transition runs, and not after it', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})
    });
    // The clock of deck.gl's transitions, which the test sets.
    const {timeline} = manager.context;
    manager.setProps({
      onError: (error: Error) => {
        throw error;
      }
    });
    timeline.setTime(5000);
    manager.setLayers([new BasemapLayer({id: 'basemap', style: backgroundStyle('#ff0000')} as any)]);
    await settle();
    expect(backgroundColor()).toEqual([255, 0, 0, 255]);
    expect(manager.needsUpdate()).toBe(false);

    manager.setLayers([new BasemapLayer({id: 'basemap', style: backgroundStyle('#0000ff')} as any)]);
    manager.updateLayers();
    expect(backgroundColor()).toEqual([255, 0, 0, 255]);
    expect(getBasemap().isLoaded).toBe(false);
    // deck.gl updates a layer with a uniform transition at the next frame.
    expect(manager.needsUpdate()).toBeTruthy();

    timeline.setTime(5150);
    manager.updateLayers();
    expect(backgroundColor()).toEqual([128, 0, 128, 255]);

    timeline.setTime(5300);
    manager.updateLayers();
    expect(backgroundColor()).toEqual([0, 0, 255, 255]);
    expect(manager.needsUpdate()).toBe(false);
    expect(getBasemap().isLoaded).toBe(true);
  });

  test('stops a running transition when the style is cleared or fails to load', async () => {
    for (const next of [null, 'https://styles.example.com/missing.json']) {
      manager = new LayerManager(new NullDevice({}), {
        viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})
      });
      // The clock of deck.gl's transitions, which the test sets: it stays in the transition.
      manager.context.timeline.setTime(5000);
      const loadOptions = {fetch: () => Promise.reject(new Error('Not found'))};
      const basemap = (style: unknown) =>
        new BasemapLayer({id: 'basemap', style, loadOptions, onError: () => {}} as any);
      manager.setLayers([basemap(backgroundStyle('#ff0000'))]);
      await settle();
      manager.setLayers([basemap(backgroundStyle('#0000ff'))]);
      manager.updateLayers();
      expect(getBasemap().isLoaded).toBe(false);

      manager.setLayers([basemap(next)]);
      await settle();
      expect(getBasemap().state.resolvedStyle).toBeNull();
      // No frame updates the empty basemap, and it is loaded.
      expect(manager.needsUpdate()).toBeFalsy();
      expect(getBasemap().isLoaded).toBe(true);
      manager.setLayers([]);
      manager.finalize();
    }
    manager = null;
  });

  test('draws a style that must load at once', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})
    });
    // The clock of deck.gl's transitions, which the test sets: no time passes.
    manager.context.timeline.setTime(5000);
    manager.setLayers([new BasemapLayer({id: 'basemap', style: backgroundStyle('#ff0000')} as any)]);
    await settle();
    // Other glyphs load with the style, as a new map (see `updateStyleByDiff`).
    const glyphs = 'https://tiles.example.com/fonts/{fontstack}/{range}.pbf';
    const style = {...backgroundStyle('#0000ff'), glyphs};
    manager.setLayers([new BasemapLayer({id: 'basemap', style} as any)]);
    await settle();
    expect(backgroundColor()).toEqual([0, 0, 255, 255]);
    expect(manager.needsUpdate()).toBe(false);
  });

  /** The colors of the background and of the sky read the global state. */
  const STATE_STYLE = {
    version: 8,
    state: {color: {default: '#ff0000'}},
    sources: {},
    sky: {'sky-color': ['global-state', 'color'], 'fog-color': '#00ff00'},
    layers: [
      {
        id: 'background',
        type: 'background',
        paint: {'background-color': ['global-state', 'color']}
      }
    ]
  };

  /** The `sky` that the sky sublayer draws, evaluated. */
  function drawnSky(): any {
    const layer = getBasemap()
      .getSubLayers()
      .find(sublayer => sublayer instanceof BasemapSkyLayer)!;
    return evaluateStyleSky((layer.props as any).sky, 2);
  }

  test('changes the values of the sky over the transition', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2, pitch: 60})
    });
    const {timeline} = manager.context;
    timeline.setTime(5000);
    const basemap = (color: string) =>
      new BasemapLayer({
        id: 'basemap',
        atmosphere: true,
        style: {...backgroundStyle('#ffffff'), sky: {'sky-color': color}}
      } as any);
    manager.setLayers([basemap('#ff0000')]);
    await settle();
    expect(drawnSky()['sky-color']).toEqual([255, 0, 0, 1]);

    manager.setLayers([basemap('#0000ff')]);
    manager.updateLayers();
    expect(drawnSky()['sky-color']).toEqual([255, 0, 0, 1]);
    expect(getBasemap().isLoaded).toBe(false);
    timeline.setTime(5150);
    manager.updateLayers();
    expect(drawnSky()['sky-color']).toEqual([128, 0, 128, 1]);
    timeline.setTime(5300);
    manager.updateLayers();
    expect(drawnSky()['sky-color']).toEqual([0, 0, 255, 1]);
    expect(getBasemap().isLoaded).toBe(true);
    expect(manager.needsUpdate()).toBe(false);
  });

  test('keeps the tile sublayers and their extra props while only the sky changes', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2, pitch: 60})
    });
    const {timeline} = manager.context;
    timeline.setTime(5000);
    const getStyleLayerProps = () => ({maskId: 'mask'});
    const basemap = (waterColor: string, skyColor: string) =>
      new BasemapLayer({
        id: 'basemap',
        atmosphere: true,
        getStyleLayerProps,
        style: {
          ...styleOf({paint: {'fill-color': waterColor}}),
          sources: {tiles: {type: 'geojson', data: {type: 'FeatureCollection', features: []}}},
          sky: {'sky-color': skyColor}
        }
      } as any);
    /** What makes the tile sublayers again when it changes. */
    const triggers = () =>
      (getBasemap().getSubLayers().find(sublayer => sublayer.id === 'basemap-tiles')!.props as any)
        .updateTriggers.renderSubLayers;
    manager.setLayers([basemap('#ff0000', '#ff0000')]);
    await settle();
    // A transition of the paint draws a copy of the style layer, also after its end.
    manager.setLayers([basemap('#0000ff', '#ff0000')]);
    manager.updateLayers();
    timeline.setTime(5300);
    manager.updateLayers();
    expect(manager.needsUpdate()).toBe(false);

    manager.setLayers([basemap('#0000ff', '#0000ff')]);
    manager.updateLayers();
    const first = triggers();
    const drawnStyle = first.find((trigger: any) => trigger?.layers);
    const extraProps = first.find((trigger: unknown) => trigger instanceof Map);
    expect(extraProps.get(drawnStyle.layers[0])).toEqual({maskId: 'mask'});
    for (const time of [5450, 5600]) {
      timeline.setTime(time);
      manager.updateLayers();
      triggers().forEach((trigger: unknown, index: number) => expect(trigger).toBe(first[index]));
    }
    expect(drawnSky()['sky-color']).toEqual([0, 0, 255, 1]);
  });

  test('keeps the tile sublayers while only the light changes, and gives them its values', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 14, pitch: 60})
    });
    const {timeline} = manager.context;
    timeline.setTime(5000);
    const box = [[-0.01, -0.01], [0.01, -0.01], [0.01, 0.01], [-0.01, 0.01], [-0.01, -0.01]];
    const basemap = (intensity: number) =>
      new BasemapLayer({
        id: 'basemap',
        style: {
          version: 8,
          sources: {tiles: {type: 'geojson', data: {type: 'Polygon', coordinates: [box]}}},
          light: {intensity},
          layers: [{id: 'buildings', type: 'fill-extrusion', source: 'tiles', paint: {'fill-extrusion-height': 10}}]
        }
      } as any);
    const extrusions = () =>
      manager!.getLayers().filter(layer => (layer.props as any).fillExtrusionLight) as any[];
    manager.setLayers([basemap(0)]);
    await vi.waitFor(() => {
      manager!.updateLayers();
      expect(extrusions().length).toBeGreaterThan(0);
    });

    manager.setLayers([basemap(1)]);
    manager.updateLayers();
    const first = extrusions();
    const tileLayer = getBasemap().getSubLayers().find(sublayer => sublayer.id === 'basemap-tiles')!;
    const renderSubLayers = vi.spyOn(Object.getPrototypeOf(tileLayer), 'renderSubLayers');
    // As a layer in the textures of a terrain.
    const drapedLayer = first.find(layer => !layer.isComposite);
    drapedLayer.state.terrainDrawMode = 'drape';
    manager.needsRedraw({clearRedrawFlags: true});
    for (const [time, intensity] of [[5150, 0.5], [5300, 1]]) {
      timeline.setTime(time);
      manager.updateLayers();
      expect(extrusions()).toHaveLength(first.length);
      extrusions().forEach((layer, index) => expect(layer).toBe(first[index]));
      expect(first[0].props.fillExtrusionLight.intensity).toBeCloseTo(intensity);
      expect(drapedLayer.getNeedsRedraw()).toBeTruthy();
      expect(manager.needsRedraw({clearRedrawFlags: true})).toBeTruthy();
    }
    expect(renderSubLayers).not.toHaveBeenCalled();
    renderSubLayers.mockRestore();
    expect(manager.needsUpdate()).toBe(false);
  });

  test('changes the values that read the global state over the transition', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2, pitch: 60})
    });
    const {timeline} = manager.context;
    timeline.setTime(5000);
    const basemap = (globalState: Record<string, unknown> | null) =>
      new BasemapLayer({id: 'basemap', atmosphere: true, style: STATE_STYLE, globalState} as any);
    const background = () =>
      (getBasemap().getSubLayers().find(sublayer => sublayer.id === 'basemap-background')!.props as any)
        .getFillColor;
    manager.setLayers([basemap(null)]);
    await settle();
    expect(background()).toEqual([255, 0, 0, 255]);
    expect(drawnSky()['sky-color']).toEqual([255, 0, 0, 1]);

    manager.setLayers([basemap({color: '#0000ff'})]);
    manager.updateLayers();
    timeline.setTime(5150);
    manager.updateLayers();
    expect(background()).toEqual([128, 0, 128, 255]);
    expect(drawnSky()['sky-color']).toEqual([128, 0, 128, 1]);
    expect(drawnSky()['fog-color']).toEqual([0, 255, 0, 1]);
    timeline.setTime(5300);
    manager.updateLayers();
    expect(background()).toEqual([0, 0, 255, 255]);
    expect(drawnSky()['sky-color']).toEqual([0, 0, 255, 1]);
    expect(manager.needsUpdate()).toBe(false);
  });

  test('applies a change at once with a transition of 0', async () => {
    manager = new LayerManager(new NullDevice({}), {
      viewport: new WebMercatorViewport({width: 64, height: 64, zoom: 2})
    });
    // The clock of deck.gl's transitions, which the test sets.
    const {timeline} = manager.context;
    const instant = {duration: 0, delay: 0};
    manager.setLayers([
      new BasemapLayer({id: 'basemap', style: backgroundStyle('#ff0000', instant)} as any)
    ]);
    await settle();
    manager.setLayers([
      new BasemapLayer({id: 'basemap', style: backgroundStyle('#0000ff', instant)} as any)
    ]);
    manager.updateLayers();
    expect(backgroundColor()).toEqual([0, 0, 255, 255]);
    expect(manager.needsUpdate()).toBe(false);
  });
});

describe('per-feature paint transitions', () => {
  /** Points of the tile, each with its color in `color`. */
  const points = ['#ff0000', '#00ff00'].map((color, index) => ({
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [0.25 + index * 0.5, 0.5]},
    properties: {layerName: 'places', color}
  }));

  function circleStyle(paint: Record<string, unknown>): ResolvedBasemapStyle {
    return {
      ...styleOf({type: 'circle', 'source-layer': 'places', paint} as any),
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}}
    } as ResolvedBasemapStyle;
  }

  /** The circle sublayer of the tile, in a frame of `style`. */
  function renderSublayer(style: ResolvedBasemapStyle): any {
    const layers = getBasemapLayers({idPrefix: 'test', mode: 'map', zoom: 10, styleDefinition: style} as any);
    const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
    const [sublayer] = vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: points,
      tile: {index: {x: 0, y: 0, z: 10}}
    });
    return sublayer;
  }

  test('updates per-feature colors of the same data when a constant opacity changes', () => {
    const from = circleStyle({'circle-color': ['get', 'color'], 'circle-opacity': 1});
    const to = circleStyle({'circle-color': ['get', 'color'], 'circle-opacity': 0.2});
    const transitions = startTransition(from, to);
    const frames = [1000, 1150, 1300].map(now => renderSublayer(transitions.apply(to, 10, now)));
    // The drawn layer and its features stay the same for the whole transition and after it.
    expect(frames[1].props.data).toBe(frames[0].props.data);
    expect(frames[2].props.data).toBe(frames[0].props.data);
    const alphas = frames.map(frame => frame.props.getFillColor(points[0])[3]);
    expect(alphas).toEqual([255, 153, 51]);
    // deck.gl calculates the colors of the same data again only for a new update trigger.
    const triggers = frames.map(frame => frame.props.updateTriggers.getFillColor);
    expect(triggers[1]).not.toEqual(triggers[0]);
    expect(triggers[2]).not.toEqual(triggers[1]);
    // A frame with the same paint keeps the trigger: no colors are calculated again.
    expect(renderSublayer(transitions.apply(to, 10, 1400)).props.updateTriggers.getFillColor).toEqual(
      triggers[2]
    );
  });

  test('updates per-feature colors of the same data for a style change without a transition', () => {
    // A layer without a `filter` keeps the features of its source layer for a new layer object.
    const from = renderSublayer(circleStyle({'circle-color': ['get', 'color'], 'circle-opacity': 1}));
    const to = renderSublayer(circleStyle({'circle-color': ['get', 'color'], 'circle-opacity': 0.2}));
    expect(to.props.data).toBe(from.props.data);
    expect(to.props.getFillColor(points[1])).toEqual([0, 255, 0, 51]);
    expect(to.props.updateTriggers.getFillColor).not.toEqual(from.props.updateTriggers.getFillColor);
    // The same values in another style object keep the trigger.
    const again = renderSublayer(circleStyle({'circle-color': ['get', 'color'], 'circle-opacity': 0.2}));
    expect(again.props.updateTriggers.getFillColor).toEqual(to.props.updateTriggers.getFillColor);
  });
});

describe('fill-extrusion height transitions', () => {
  /** Buildings of the tile, each with a base of 0, 1 or 2 in `b`. */
  const buildings = Array.from({length: 30}, (_, index) => {
    const x = (index % 6) / 6;
    const y = Math.floor(index / 6) / 6;
    return {
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [x, y],
            [x + 0.1, y],
            [x + 0.1, y + 0.1],
            [x, y + 0.1],
            [x, y]
          ]
        ]
      },
      properties: {layerName: 'land', b: index % 3}
    };
  });

  function extrusionStyle(paint: Record<string, unknown>): ResolvedBasemapStyle {
    return {
      ...styleOf({type: 'fill-extrusion', 'source-layer': 'land', paint} as any),
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}}
    } as ResolvedBasemapStyle;
  }

  /** The extrusion sublayer of the tile, in a frame of `style`. */
  function renderSublayer(style: ResolvedBasemapStyle): any {
    const layers = getBasemapLayers({idPrefix: 'test', mode: 'map', zoom: 15, styleDefinition: style} as any);
    const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
    const [sublayer] = vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: buildings,
      tile: {index: {x: 0, y: 0, z: 15}}
    });
    return sublayer;
  }

  /** The data of the extrusion sublayer of the tile, in a frame of `style`. */
  function renderData(style: ResolvedBasemapStyle): unknown {
    return renderSublayer(style).props.data;
  }

  /** The frames of a transition from `from` to `to` in which the extrusion data changes. */
  function countDataChanges(from: ResolvedBasemapStyle, to: ResolvedBasemapStyle): number {
    const transitions = startTransition(from, to);
    let data = renderData(transitions.apply(to, 15, 1000));
    let changes = 0;
    for (let now = 1016; now <= 1320; now += 16) {
      const next = renderData(transitions.apply(to, 15, now));
      changes += next === data ? 0 : 1;
      data = next;
    }
    return changes;
  }

  test('keeps the raised polygons while a height transition does not change the base', () => {
    // deck.gl tessellates all of the polygons again for new data: once per frame otherwise.
    for (const base of [5, ['get', 'b']]) {
      const from = extrusionStyle({'fill-extrusion-height': 10, 'fill-extrusion-base': base});
      const to = extrusionStyle({'fill-extrusion-height': 50, 'fill-extrusion-base': base});
      expect(countDataChanges(from, to)).toBe(0);
    }
  });

  test('updates the per-feature elevations at each frame of the same data', () => {
    const from = extrusionStyle({'fill-extrusion-height': 10, 'fill-extrusion-base': ['get', 'b']});
    const to = extrusionStyle({'fill-extrusion-height': 50, 'fill-extrusion-base': ['get', 'b']});
    const transitions = startTransition(from, to);
    const first = renderSublayer(transitions.apply(to, 15, 1100));
    const second = renderSublayer(transitions.apply(to, 15, 1200));
    expect(second.props.data).toBe(first.props.data);
    expect(second.props.getElevation(buildings[1])).not.toBe(first.props.getElevation(buildings[1]));
    // deck.gl calculates the elevations of the same data again only for a new update trigger.
    expect(second.props.updateTriggers.getElevation).not.toEqual(
      first.props.updateTriggers.getElevation
    );
  });

  test('raises the polygons again when the height clamps the base', () => {
    const from = extrusionStyle({'fill-extrusion-height': 10, 'fill-extrusion-base': ['get', 'b']});
    const to = extrusionStyle({'fill-extrusion-height': 0, 'fill-extrusion-base': ['get', 'b']});
    const transitions = startTransition(from, to);
    const first = renderData(transitions.apply(to, 15, 1000)) as any[];
    const last = renderData(transitions.apply(to, 15, 1300)) as any[];
    expect(last).not.toBe(first);
    expect(first.some(feature => feature.geometry.coordinates[0][0][2] > 0)).toBe(true);
    // At a height of 0, every base is 0: the polygons are not raised.
    expect(last.every(feature => feature.geometry.coordinates[0][0][2] === undefined)).toBe(true);
  });
});

/** `light` and `sky` of a style that `transitions` draws at `now`, evaluated. */
function drawnLightAndSky(
  transitions: StyleTransitions,
  style: ResolvedBasemapStyle,
  now: number
) {
  const {light, sky} = transitions.apply(style, 10, now);
  return {light: evaluateStyleLight(light, 10), sky: evaluateStyleSky(sky, 10)};
}

/** A style without layers, with these root properties. */
function rootStyleOf(properties: Record<string, unknown>): ResolvedBasemapStyle {
  return {version: 8, sources: {}, layers: [], ...properties};
}

// The values are those that MapLibre GL JS 6.13 evaluates at the same times.
describe('transitions of light and sky', () => {
  const RED_SKY = {'sky-color': '#ff0000', 'fog-ground-blend': 0.2, 'atmosphere-blend': 0};
  const from = rootStyleOf({
    light: {anchor: 'map', position: [1, 0, 0], color: '#ff0000', intensity: 0},
    sky: RED_SKY
  });
  const to = rootStyleOf({
    light: {anchor: 'viewport', position: [2, 90, 90], color: '#0000ff', intensity: 1},
    sky: {'sky-color': '#0000ff', 'fog-ground-blend': 1, 'atmosphere-blend': 1}
  });

  test('ease the values over 300 ms, and change the anchor of the light at once', () => {
    const transitions = startTransition(from, to);
    const quarter = drawnLightAndSky(transitions, to, 1075);
    expect(quarter.light).toEqual({
      anchor: 'viewport',
      position: [1.0625, 5.625, 5.625],
      color: [239, 0, 16, 1],
      intensity: 0.0625
    });
    expect(quarter.sky['sky-color']).toEqual([239, 0, 16, 1]);
    expect(quarter.sky['fog-ground-blend']).toBeCloseTo(0.25);
    expect(quarter.sky['atmosphere-blend']).toBe(0.0625);

    const middle = drawnLightAndSky(transitions, to, 1150);
    expect(middle.light).toEqual({
      anchor: 'viewport',
      position: [1.5, 45, 45],
      color: [128, 0, 128, 1],
      intensity: 0.5
    });
    expect(middle.sky['sky-color']).toEqual([128, 0, 128, 1]);
    expect(middle.sky['fog-ground-blend']).toBeCloseTo(0.6);
    expect(middle.sky['atmosphere-blend']).toBe(0.5);

    expect(transitions.isActive).toBe(true);
    const last = transitions.apply(to, 10, 1300);
    expect(last.light).toBe(to.light);
    expect(last.sky).toBe(to.sky);
    expect(transitions.isActive).toBe(false);
  });

  test('fade a sky that the style removes, and keep the blends without a fade', () => {
    const blends = {'sky-horizon-blend': 0.4, 'horizon-fog-blend': 0.6};
    const withSky = rootStyleOf({sky: {...RED_SKY, ...blends}});
    const without = rootStyleOf({});
    const transitions = startTransition(withSky, without);
    const {sky} = drawnLightAndSky(transitions, without, 1150);
    expect(sky).toEqual({
      'sky-color': [128, 0, 0, 0.5],
      'horizon-color': [128, 128, 128, 0.5],
      'fog-color': [128, 128, 128, 0.5],
      'fog-ground-blend': 0.6000000000000001,
      'atmosphere-blend': 0,
      ...blends
    });
    expect(transitions.apply(without, 10, 1300).sky).toBeUndefined();
    expect(transitions.isActive).toBe(false);
  });

  test('fade a sky that the style adds, and take a light from the default light', () => {
    const none = rootStyleOf({});
    const transitions = startTransition(none, from);
    const quarter = drawnLightAndSky(transitions, from, 1075);
    expect(quarter.light).toEqual({
      anchor: 'map',
      position: [1.140625, 196.875, 28.125],
      color: [255, 239, 239, 1],
      intensity: 0.46875
    });
    expect(quarter.sky['sky-color']).toEqual([16, 0, 0, 0.0625]);
    expect(quarter.sky['fog-ground-blend']).toBeCloseTo(0.95);
    expect(transitions.apply(from, 10, 1300).sky).toBe(from.sky);
  });

  test('ease to the default of a property that the new object does not have', () => {
    const fewer = rootStyleOf({light: {}, sky: {}});
    const transitions = startTransition(from, fewer);
    const {light, sky} = drawnLightAndSky(transitions, fewer, 1150);
    expect(light.intensity).toBe(0.25);
    expect(sky['fog-ground-blend']).toBeCloseTo(0.35);
    expect(drawnLightAndSky(transitions, fewer, 1300)).toEqual({
      light: evaluateStyleLight({}, 10),
      sky: evaluateStyleSky({}, 10)
    });
  });

  test("take the property's transition, then the style's", () => {
    const options = rootStyleOf({
      transition: {duration: 1000},
      light: {...(from.light as object), intensity: 1, 'intensity-transition': {duration: 150, delay: 75}},
      sky: {
        ...RED_SKY,
        'sky-color': '#0000ff',
        'sky-color-transition': {duration: 300},
        'fog-ground-blend': 1
      }
    });
    const transitions = startTransition(from, options);
    const samples = [1075, 1150, 1300].map(now => drawnLightAndSky(transitions, options, now));
    expect(samples.map(({light}) => light.intensity)).toEqual([0, 0.5, 1]);
    expect(samples.map(({sky}) => sky['sky-color'])).toEqual([
      [239, 0, 16, 1],
      [128, 0, 128, 1],
      [0, 0, 255, 1]
    ]);
    expect(samples[2].sky['fog-ground-blend']).toBeCloseTo(0.2864);
    expect(transitions.isActive).toBe(true);
  });

  test('keep the drawn style and its layers while only the sky changes', () => {
    const layers = styleOf({paint: {'fill-color': '#ff0000'}}).layers;
    const [red, blue] = ['#ff0000', '#0000ff'].map(color =>
      rootStyleOf({layers, light: from.light, sky: {'sky-color': color}})
    );
    const transitions = startTransition(red, blue);
    const first = transitions.apply(blue, 10, 1100);
    const sky = first.sky;
    const second = transitions.apply(blue, 10, 1200);
    // The tile sublayers are made again for another style object.
    expect(second).toBe(first);
    expect(second.sky).not.toBe(sky);
    const last = transitions.apply(blue, 10, 1300);
    expect(last).toBe(first);
    expect(last.sky).toBe(blue.sky);
    // The style itself does not change.
    expect(blue.sky).toEqual({'sky-color': '#0000ff'});

    const bright = rootStyleOf({layers, light: {intensity: 1}, sky: blue.sky});
    transitions.apply(bright, 10, 2000);
    const drawn = transitions.apply(bright, 10, 2100);
    expect(evaluateStyleLight(drawn.light, 10).intensity).toBeGreaterThan(0);
    expect(transitions.apply(bright, 10, 2300)).toBe(drawn);
    expect(drawn.light).toBe(bright.light);
  });

  test('evaluate the light at the zoom step at which the layers draw it', () => {
    const [before, after] = [0.5, ['step', ['zoom'], 0, 10.1, 1]].map(intensity =>
      rootStyleOf({light: {intensity}})
    );
    const transitions = new StyleTransitions();
    transitions.apply(before, 10.15, 0);
    // Zoom 10.15 is in the step of zoom 10, where the new intensity is 0.
    transitions.apply(after, 10.15, 1000);
    const drawnIntensity = (now: number) =>
      evaluateStyleLight(transitions.apply(after, 10.15, now).light, 10).intensity;
    expect(drawnIntensity(1150)).toBeCloseTo(0.25);
    expect(drawnIntensity(1299)).toBeCloseTo(0);
    expect(drawnIntensity(1300)).toBe(0);
  });

  test('take the default, which the layers draw, for a value of the wrong type', () => {
    const [invalid, valid] = [
      {intensity: 'bright', position: [1, 2]},
      {intensity: 1, position: [2.15, 90, 60]}
    ].map(light => rootStyleOf({light}));
    // The defaults are 0.5 and [1.15, 210, 30].
    const middle = {intensity: 0.75, position: [1.65, 150, 45]};
    for (const [from, to] of [[invalid, valid], [valid, invalid]]) {
      const {light} = drawnLightAndSky(startTransition(from, to), to, 1150);
      expect(light).toMatchObject(middle);
    }
    const [one, two] = [1, 2].map(color => styleOf({paint: {'fill-outline-color': color}}));
    expect(drawnPaint(startTransition(one, two), two, 'fill-outline-color', 1150)).toBeUndefined();
  });

  test('do not take a style layer with the id sky or light for the sky or the light', () => {
    const [red, blue] = ['#ff0000', '#0000ff'].map(color => ({
      ...styleOf({id: 'sky', type: 'background', paint: {'background-color': color}}),
      sky: RED_SKY
    }));
    const transitions = startTransition(red, blue);
    const drawn = transitions.apply(blue, 10, 1150);
    expect(drawn.layers[0].paint).toEqual({'background-color': 'rgba(128,0,128,1)'});
    expect(drawn.sky).toBe(RED_SKY);
  });
});

describe('transitions of a change of the global state', () => {
  /** Applies `style` with a global state to `transitions`, as a frame at `now` draws it. */
  function createStateStyle(style: ResolvedBasemapStyle) {
    const cache = createGlobalStateCache();
    const transitions = new StyleTransitions();
    const apply = (globalState: BasemapGlobalState, now: number) =>
      transitions.apply(getStyleWithGlobalState(style, globalState, cache), 10, now);
    return {transitions, apply};
  }

  const color = ['global-state', 'color'];
  const style = rootStyleOf({
    state: {color: {default: '#ff0000'}, intensity: {default: 0.2}},
    light: {intensity: ['global-state', 'intensity']},
    sky: {'sky-color': color, 'fog-color': '#00ff00'},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': color}},
      {id: 'other', type: 'background', paint: {'background-color': '#ffffff'}}
    ]
  });

  test('ease the values that read it over the transition of the style', () => {
    const {transitions, apply} = createStateStyle(style);
    apply({}, 0);
    expect(transitions.isActive).toBe(false);
    apply({color: '#0000ff', intensity: 1}, 1000);
    const middle = apply({color: '#0000ff', intensity: 1}, 1150);
    expect(middle.layers[0].paint?.['background-color']).toBe('rgba(128,0,128,1)');
    expect(middle.layers[1]).toBe(style.layers[1]);
    expect(evaluateStyleSky(middle.sky, 10)['sky-color']).toEqual([128, 0, 128, 1]);
    expect(evaluateStyleSky(middle.sky, 10)['fog-color']).toEqual([0, 255, 0, 1]);
    expect(evaluateStyleLight(middle.light, 10).intensity).toBeCloseTo(0.6);

    const last = apply({color: '#0000ff', intensity: 1}, 1300);
    expect(transitions.isActive).toBe(false);
    expect(last.layers[0].paint).toBe(style.layers[0].paint);
    expect(evaluateStyleSky(last.sky, 10)['sky-color']).toEqual([0, 0, 255, 1]);
    // A value that no value of the style reads starts no transition.
    apply({color: '#0000ff', intensity: 1, other: 1}, 1400);
    expect(transitions.isActive).toBe(false);
  });

  test('go on from the value of the moment, each with its own state', () => {
    const {transitions, apply} = createStateStyle(style);
    apply({}, 0);
    apply({color: '#0000ff'}, 1000);
    apply({color: '#00ff00'}, 1150);
    const skyColor = (now: number) => {
      const {layers, sky} = apply({color: '#00ff00'}, now);
      const drawn = evaluateStyleSky(sky, 10)['sky-color'];
      expect(layers[0].paint?.['background-color']).toBe(
        now < 1450 ? `rgba(${drawn.join(',')})` : color
      );
      return drawn;
    };
    expect(skyColor(1150)).toEqual([128, 0, 128, 1]);
    // The first change is complete: half of the way from its blue to green.
    expect(skyColor(1300)).toEqual([0, 128, 128, 1]);
    expect(skyColor(1450)).toEqual([0, 255, 0, 1]);
    expect(transitions.isActive).toBe(false);
  });

  test('keep a prior pattern with the state from before, for the images and the zoom', () => {
    const pattern = (zoom: string) => [
      'coalesce',
      ['image', ['concat', ['global-state', 'kind'], zoom]],
      ['image', 'fallback']
    ];
    const style = styleOf({paint: {'fill-pattern': ['step', ['zoom'], pattern('-low'), 10, pattern('')]}});
    const {apply} = createStateStyle(style);
    const drawnPatterns = (kind: string, now: number) => {
      const property = getCompiledStyleProperty(apply({kind}, now).layers[0], 'fill-pattern');
      return [9, 10].map(zoom =>
        String(property?.evaluate(zoom, undefined, ['fallback', 'a', 'b', 'b-low']))
      );
    };
    expect(drawnPatterns('a', 0)).toEqual(['fallback', 'a']);
    expect(drawnPatterns('b', 1000)).toEqual(['fallback', 'a']);
    expect(drawnPatterns('b', 1299)).toEqual(['fallback', 'a']);
    expect(drawnPatterns('b', 1300)).toEqual(['b-low', 'b']);
  });

  describe('draw a prior per-feature value', () => {
    const perFeature = ['case', ['has', 'color'], color, '#000000'];
    const feature = {type: 3, properties: {color: true}};
    const [red, green, blue] = ['#ff0000', '#00ff00', '#0000ff'];

    /** Draws the styles of the paint values with their state, and gives a color of `feature`. */
    function createDrawing(name: string) {
      const cache = createGlobalStateCache();
      const transitions = new StyleTransitions();
      return (style: ResolvedBasemapStyle, state: string, now: number) => {
        const stateStyle = getStyleWithGlobalState(style, {color: state}, cache);
        const [layer] = transitions.apply(stateStyle, 10, now).layers;
        return getCompiledStyleProperty(layer, name)?.evaluate(10, feature);
      };
    }

    test('with its state when the new value reads no state', () => {
      const [before, after, last] = [perFeature, blue, green].map(value =>
        styleOf({paint: {'fill-color': value}})
      );
      const drawnColor = createDrawing('fill-color');
      expect(drawnColor(before, red, 0)).toEqual([255, 0, 0, 1]);
      expect(drawnColor(after, red, 1000)).toEqual([255, 0, 0, 1]);
      expect(drawnColor(after, red, 1200)).toEqual([255, 0, 0, 1]);
      // The first change goes on below another one.
      expect(drawnColor(last, red, 1200)).toEqual([255, 0, 0, 1]);
      expect(drawnColor(last, red, 1299)).toEqual([255, 0, 0, 1]);
      expect(drawnColor(last, red, 1350)).toEqual([0, 128, 128, 1]);
      expect(drawnColor(last, red, 1500)).toEqual([0, 255, 0, 1]);
    });

    test('with the state of now when the layer reads it, as MapLibre GL JS does', () => {
      // After the change, the outline takes the color of the fill. The update trigger of the outline
      // is then the same, because the expression is the same. So the color must be the same too.
      const [before, after] = [
        {'fill-color': perFeature, 'fill-outline-color': perFeature},
        {'fill-color': perFeature}
      ].map(paint => styleOf({paint}));
      const drawnColor = createDrawing('fill-outline-color');
      expect(drawnColor(before, red, 0)).toEqual([255, 0, 0, 1]);
      expect(drawnColor(after, blue, 1000)).toEqual([0, 0, 255, 1]);
      expect(drawnColor(after, blue, 1299)).toEqual([0, 0, 255, 1]);
      expect(drawnColor(after, blue, 1300)).toBeUndefined();
    });
  });

  test('keep the state from before in a branch that does not run', () => {
    // Without a color in the state, a null is not a valid color.
    const branch = ['case', ['global-state', 'custom'], color, '#ff0000'];
    const paint = {'fill-color': branch, 'fill-color-transition': {delay: 100}};
    const {apply} = createStateStyle(styleOf({paint}));
    const drawnColor = (state: BasemapGlobalState, now: number) =>
      getCompiledStyleProperty(apply(state, now).layers[0], 'fill-color')?.evaluate(10);
    const after = {custom: true, color: '#0000ff'};
    expect(drawnColor({custom: false}, 0)).toEqual([255, 0, 0, 1]);
    expect(drawnColor(after, 1000)).toEqual([255, 0, 0, 1]);
    expect(drawnColor(after, 1250)).toEqual([128, 0, 128, 1]);
    expect(drawnColor(after, 1400)).toEqual([0, 0, 255, 1]);
  });

  test('draw a new state of a per-feature value at once', () => {
    const perFeature = ['case', ['has', 'color'], color, '#000000'];
    const {transitions, apply} = createStateStyle(styleOf({paint: {'fill-color': perFeature}}));
    apply({color: '#ff0000'}, 0);
    const [layer] = apply({color: '#0000ff'}, 1000).layers;
    expect(transitions.isActive).toBe(false);
    const feature = {type: 3, properties: {color: true}};
    expect(getCompiledStyleProperty(layer, 'fill-color')?.evaluate(10, feature)).toEqual([
      0, 0, 255, 1
    ]);
  });

  test('start from the default for a value that is not valid, which logs one time', () => {
    const warn = vi.spyOn(log, 'warn').mockReturnValue(() => {});
    const invalid = ['to-color', color, ['no-such-operator']];
    const createStyle = (value: unknown) =>
      rootStyleOf({
        sky: {'sky-color': value},
        layers: [{id: 'background', type: 'background', paint: {'background-color': value}}]
      });
    const cache = createGlobalStateCache();
    const transitions = new StyleTransitions();
    const apply = (style: ResolvedBasemapStyle, state: BasemapGlobalState, now: number) => {
      const {layers, sky} = transitions.apply(getStyleWithGlobalState(style, state, cache), 10, now);
      return [
        getCompiledStyleProperty(layers[0], 'background-color')?.evaluate(10),
        evaluateStyleSky(sky, 10)['sky-color']
      ];
    };
    const [before, after] = [invalid, '#ffffff'].map(createStyle);
    for (const [now, value] of ['#ff0000', '#00ff00', '#0000ff'].entries()) {
      apply(before, {color: value}, now * 1000);
      apply(before, {color: value}, now * 1000 + 150);
    }
    expect(warn.mock.calls.map(([message]) => String(message).split(':')[0])).toEqual([
      'Ignoring invalid style value for background-color',
      'Ignoring invalid style value for sky.sky-color'
    ]);
    warn.mockRestore();
    apply(after, {}, 4000);
    // The defaults are black and #88C6FC.
    expect(apply(after, {}, 4150)).toEqual([
      [128, 128, 128, 1],
      [196, 227, 254, 1]
    ]);
  });

  test('read a change between two values that JSON writes the same', () => {
    const opacity = ['case', ['>', ['global-state', 'o'], 0], 0.2, 0.8];
    const {apply} = createStateStyle(styleOf({paint: {'fill-opacity': opacity}}));
    apply({o: Infinity}, 0);
    apply({o: -Infinity}, 1000);
    expect(apply({o: -Infinity}, 1150).layers[0].paint?.['fill-opacity']).toBeCloseTo(0.5);
  });
});
