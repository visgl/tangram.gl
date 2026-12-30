// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test} from 'vitest';
import {LayerManager, WebMercatorViewport} from '@deck.gl/core';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapLayer} from '../src/basemap-layer';
import {getBasemapLayers} from '../src/index.ts';
import {getLineDash} from '../src/line-dash-extension';
import {
  easeTransition,
  getPaintTransitionOptions,
  interpolatePaintValue,
  PaintTransitions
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
  transitions: PaintTransitions,
  style: ResolvedBasemapStyle,
  name: string,
  now: number,
  zoom = 10
): unknown {
  return transitions.apply(style, zoom, now).layers[0].paint?.[name];
}

/** The transitions of a change from `from` to `to` at time 1000. */
function startTransition(from: ResolvedBasemapStyle, to: ResolvedBasemapStyle): PaintTransitions {
  const transitions = new PaintTransitions();
  transitions.apply(from, 10, 0);
  transitions.update(from, to, 1000);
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

describe('getPaintTransitionOptions', () => {
  const layer = {id: 'water', type: 'fill', paint: {'fill-color-transition': {duration: 50}}};

  test('is 300 ms with no delay without a transition', () => {
    expect(getPaintTransitionOptions(undefined, {id: 'a', type: 'fill'}, 'fill-color')).toEqual({
      duration: 300,
      delay: 0
    });
  });

  test("takes the style's transition, then the property's, field by field", () => {
    expect(getPaintTransitionOptions({duration: 500, delay: 20}, layer, 'fill-opacity')).toEqual({
      duration: 500,
      delay: 20
    });
    expect(getPaintTransitionOptions({duration: 500, delay: 20}, layer, 'fill-color')).toEqual({
      duration: 50,
      delay: 20
    });
  });

  test('ignores a value that is not a number of 0 or more', () => {
    expect(getPaintTransitionOptions({duration: -1, delay: '5'}, layer, 'fill-opacity')).toEqual({
      duration: 300,
      delay: 0
    });
  });
});

describe('interpolatePaintValue', () => {
  test('interpolates numbers, colors and number arrays linearly', () => {
    expect(interpolatePaintValue('fill-opacity', 0, 1, 0.25)).toBe(0.25);
    // Colors interpolate in RGB with alpha not premultiplied, as MapLibre GL JS does.
    expect(interpolatePaintValue('fill-color', [255, 0, 0, 1], [0, 0, 255, 0.5], 0.5)).toEqual([
      127.5, 0, 127.5, 0.75
    ]);
    expect(interpolatePaintValue('fill-translate', [0, 0], [10, -4], 0.5)).toEqual([5, -2]);
  });

  test('does not interpolate other values', () => {
    expect(interpolatePaintValue('fill-pattern', 'a', 'b', 0.5)).toBeUndefined();
    expect(interpolatePaintValue('fill-translate', [0, 0], [1, 2, 3], 0.5)).toBeUndefined();
    expect(interpolatePaintValue('fill-opacity', undefined, 1, 0.5)).toBeUndefined();
    // MapLibre GL JS does not interpolate a cross-faded property in a transition.
    expect(interpolatePaintValue('line-dasharray', [2, 2], [4, 1], 0.5)).toBeUndefined();
  });
});

describe('PaintTransitions', () => {
  const red = styleOf({paint: {'fill-color': '#ff0000'}});
  const blue = styleOf({paint: {'fill-color': '#0000ff'}});

  test('draws a style without transitions as it is', () => {
    const transitions = new PaintTransitions();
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

  test('starts a new change from the value of the moment', () => {
    const transitions = startTransition(red, blue);
    expect(drawnPaint(transitions, blue, 'fill-color', 1150)).toBe('rgba(128,0,128,1)');
    const green = styleOf({paint: {'fill-color': '#00ff00'}});
    transitions.update(blue, green, 1150);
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

  test('stops when the style changes without a diff', () => {
    const transitions = startTransition(red, blue);
    const reloaded = styleOf({paint: {'fill-color': '#0000ff'}});
    expect(transitions.apply(reloaded, 10, 1100)).toBe(reloaded);
    expect(transitions.isActive).toBe(false);
  });

  test('has no transition for a new layer or a layer of another type', () => {
    const line = styleOf({type: 'line', paint: {'line-color': '#0000ff'}});
    expect(startTransition(red, line).isActive).toBe(false);
    const other = {...blue, layers: [{...blue.layers[0], id: 'other'}]};
    expect(startTransition(red, other).isActive).toBe(false);
  });
});

describe('BasemapLayer paint transitions', () => {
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

describe('PaintTransitions with global state', () => {
  const opacity = ['global-state', 'o'];

  test('evaluates a target that reads the global state with that state', () => {
    const to = styleOf({paint: {'fill-opacity': opacity}});
    const transitions = startTransition(styleOf({paint: {'fill-opacity': 0}}), to);
    // At the middle of the default 300 ms, the value is half of the state's 0.2.
    const middle = transitions.apply(to, 10, 1150, {o: 0.2}).layers[0].paint?.['fill-opacity'];
    expect(middle).toBeCloseTo(0.1);
  });

  test('evaluates a start value that reads the global state with that state', () => {
    const from = styleOf({paint: {'fill-opacity': opacity}});
    const to = styleOf({paint: {'fill-opacity': 0}});
    const transitions = new PaintTransitions();
    transitions.apply(from, 10, 0, {o: 0.4});
    transitions.update(from, to, 1000);
    const middle = transitions.apply(to, 10, 1150, {o: 0.4}).layers[0].paint?.['fill-opacity'];
    expect(middle).toBeCloseTo(0.2);
  });

  test('reads a changed state in a running transition', () => {
    const to = styleOf({paint: {'fill-opacity': opacity}});
    const transitions = startTransition(styleOf({paint: {'fill-opacity': 0}}), to);
    transitions.apply(to, 10, 1150, {o: 0.2});
    const changed = transitions.apply(to, 10, 1150, {o: 0.8}).layers[0].paint?.['fill-opacity'];
    expect(changed).toBeCloseTo(0.4);
  });
});

describe('PaintTransitions with non-finite global state', () => {
  test('reads a change between Infinity and -Infinity in a running transition', () => {
    const opacity = ['case', ['>', ['global-state', 'o'], 0], 0.2, 0.8];
    const to = styleOf({paint: {'fill-opacity': opacity}});
    const transitions = startTransition(styleOf({paint: {'fill-opacity': 0}}), to);
    transitions.apply(to, 10, 1150, {o: Infinity});
    const changed = transitions.apply(to, 10, 1150, {o: -Infinity}).layers[0].paint?.['fill-opacity'];
    expect(changed).toBeCloseTo(0.4);
  });
});
