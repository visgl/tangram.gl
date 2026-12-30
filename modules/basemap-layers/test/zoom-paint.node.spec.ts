// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {OrthographicView} from '@deck.gl/core';
import {ClipExtension, DataFilterExtension, MaskExtension} from '@deck.gl/extensions';
import {describe, expect, test, vi} from 'vitest';
import {getBasemapLayers} from '../src/index.ts';
import type {BasemapFeatureState} from '../src/feature-state';
import {ZoomPaintContext, getStyleLayerPropsMap, getZoomPaintValues} from '../src/globe-layers';
import {getStyleAccessor} from '../src/style-accessor';
import {compileStylePropertyValue, getZoomInterpolationFactor} from '../src/style-expression';
import {
  ZOOM_PAINT_FILL_COLOR_ROW,
  ZOOM_PAINT_INTERPOLATION_ROW,
  ZOOM_PAINT_LINE_COLOR_ROW,
  ZOOM_PAINT_LINE_INTERPOLATION_ROW,
  ZOOM_PAINT_WIDTH_ROW,
  ZoomPaintExtension,
  getFloat16Bits,
  getZoomPaintOffset,
  packNextLinePaint
} from '../src/zoom-paint-extension';

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

function feature(type: string, properties: Record<string, unknown> = {}) {
  const coordinates =
    type === 'Polygon'
      ? [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0]
          ]
        ]
      : [
          [0, 0],
          [1, 1]
        ];
  return {
    type: 'Feature',
    geometry: {type, coordinates},
    properties: {layerName: 'land', ...properties}
  };
}

function makeStyle(styleLayers: Record<string, unknown>[]): any {
  return {
    version: 8,
    sources: SOURCES,
    layers: styleLayers.map(layer => ({source: 'tiles', 'source-layer': 'land', ...layer}))
  };
}

/** The tile layer state that tiles share, as in `StyledMVTLayer`. */
const context = new ZoomPaintContext();

/**
 * Renders one tile's sublayers, with paint from `ZoomPaintExtension` as `StyledMVTLayer` does on
 * WebGL, or without it.
 */
function renderTile(
  style: any,
  features: unknown[],
  zoom: number,
  webgl = true,
  featureState?: BasemapFeatureState,
  tileProps: Record<string, unknown> = {},
  extraProps?: Record<string, unknown>
): any[] {
  const styleDefinition = Array.isArray(style) ? makeStyle(style) : style;
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    zoom,
    featureState,
    styleLayerProps: extraProps && getStyleLayerPropsMap(styleDefinition, () => extraProps),
    styleDefinition
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({
      id: 'tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: 12}},
      zoomPaintContext: webgl ? context : null,
      ...tileProps
    })
    .flat();
}

/** A sublayer's zoom paint values at a zoom. */
function valuesAt(layer: any, zoom: number): Float32Array {
  return layer.props.zoomPaint.getValues(zoom, layer.props.zoomPaintBucket);
}

/** An accessor's value for each of a sublayer's features. */
function valuesOf(layer: any, accessor: string): unknown[] {
  const value = layer.props[accessor];
  return layer.props.data.map((object: any, index: number) =>
    typeof value === 'function' ? value(object, {index}) : value
  );
}

/** The number of the bits of a 16-bit float. */
function readFloat16(bits: number): number {
  const exponent = (bits >> 10) & 0x1f;
  const magnitude = exponent
    ? 2 ** (exponent - 15) * (1 + (bits & 0x3ff) / 1024)
    : 2 ** -24 * (bits & 0x3ff);
  return bits & 0x8000 ? -magnitude : magnitude;
}

/** The values that the shaders read from a packed paint. */
function unpackPaint([width, offsetAndGap, blurAndPart, color]: number[]) {
  return {
    part: blurAndPart >>> 16,
    width: new Float32Array(new Uint32Array([width]).buffer)[0],
    offset: [offsetAndGap & 0xffff, offsetAndGap >>> 16, blurAndPart & 0xffff].map(readFloat16),
    color: [0, 8, 16, 24].map(shift => (color >>> shift) & 0xff)
  };
}

/** The paint of each feature at the next zoom step. */
function nextPaintOf(layer: any): ReturnType<typeof unpackPaint>[] {
  return (valuesOf(layer, 'getNextLinePaint') as number[][]).map(unpackPaint);
}

/** The texel of a style layer in a row of zoom paint values. */
function texel(values: Float32Array, row: number, part: number): number[] {
  const offset = getZoomPaintOffset(row, part);
  return Array.from(values.subarray(offset, offset + 4));
}

const ZOOM_WIDTH = ['interpolate', ['linear'], ['zoom'], 10, 1, 14, 5];
const line = (id: string, paint: Record<string, unknown>) => ({id, type: 'line', paint});
const fill = (id: string, paint: Record<string, unknown>) => ({id, type: 'fill', paint});

describe('fills and lines take zoom-dependent paint from a texture', () => {
  test('a batch of constant widths and colors has constant attributes and per-part values', () => {
    const road = feature('LineString');
    const styleLayers = [
      line('casing', {'line-color': '#000000', 'line-width': ZOOM_WIDTH}),
      line('road', {'line-color': '#ffffff', 'line-width': 2})
    ];
    const [layer] = renderTile(styleLayers, [road], 12);
    expect(layer.props.extensions.some((e: unknown) => e instanceof ZoomPaintExtension)).toBe(true);
    expect(layer.props.getLineWidth).toBe(1);
    expect(layer.props.getLineColor).toEqual([0, 0, 0, 0]);
    expect(valuesOf(layer, 'getStylePart')).toEqual([0, 1]);

    const values = valuesAt(layer, 12);
    expect(texel(values, ZOOM_PAINT_WIDTH_ROW, 0)[0]).toBe(3);
    expect(texel(values, ZOOM_PAINT_WIDTH_ROW, 1)[0]).toBe(2);
    expect(texel(values, ZOOM_PAINT_LINE_COLOR_ROW, 0)).toEqual([0, 0, 0, 1]);
    expect(texel(values, ZOOM_PAINT_LINE_COLOR_ROW, 1)).toEqual([1, 1, 1, 1]);
    expect(valuesAt(layer, 13)[getZoomPaintOffset(ZOOM_PAINT_WIDTH_ROW, 0)]).toBe(4);
  });

  test('gives each part the width and colors the CPU path draws, at every zoom step', () => {
    const features = [feature('LineString', {w: 3}), feature('Polygon')];
    const styleLayers = [
      line('a', {
        'line-width': ZOOM_WIDTH,
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.2, 14, 1]
      }),
      line('b', {'line-width': ['get', 'w'], 'line-color': '#336699'}),
      line('c', {'line-color': ['interpolate', ['linear'], ['zoom'], 10, '#000', 14, '#fff']})
    ];
    for (const zoom of [10, 11.25, 12.5, 13.75]) {
      const [cpu] = renderTile(styleLayers, features, zoom, false);
      const [gpu] = renderTile(styleLayers, features, zoom);
      const values = valuesAt(gpu, zoom);
      const parts = valuesOf(gpu, 'getStylePart') as number[];
      const widths = valuesOf(gpu, 'getLineWidth') as number[];
      const colors = valuesOf(gpu, 'getLineColor') as number[][];
      const cpuWidths = valuesOf(cpu, 'getLineWidth') as number[];
      const cpuColors = valuesOf(cpu, 'getLineColor') as number[][];
      parts.forEach((part, index) => {
        // The shader multiplies the width attribute by the part's width.
        expect(widths[index] * texel(values, ZOOM_PAINT_WIDTH_ROW, part)[0]).toBeCloseTo(
          cpuWidths[index],
          5
        );
        const color = texel(values, ZOOM_PAINT_LINE_COLOR_ROW, part);
        // The shader takes the attribute where the part's alpha is negative.
        const drawn = color[3] < 0 ? colors[index] : color.map(channel => channel * 255);
        // An 8 bit attribute rounds the CPU path's batched colors.
        drawn.forEach((channel, i) =>
          expect(channel).toBeCloseTo(new Uint8ClampedArray([cpuColors[index][i]])[0], 4)
        );
      });
    }
  });

  test('evaluates the width at the exact viewport zoom', () => {
    const width = ['interpolate', ['linear'], ['zoom'], 15, 3, 16, 6];
    const style = makeStyle([line('road', {'line-width': width})]).layers;
    expect(texel(getZoomPaintValues(style, 15.6), ZOOM_PAINT_WIDTH_ROW, 0)[0]).toBeCloseTo(4.8, 6);
    const accessor = (exactZoom: boolean) =>
      getStyleAccessor(style[0], ['line-width'], 15.6, ([value]) => value, undefined, {exactZoom}).value;
    expect(accessor(true)).toBeCloseTo(4.8, 6);
    expect(accessor(false)).toBe(4.5);
  });

  test('draws at the supplied zoom when the viewport is in another style step', () => {
    const width = ['interpolate', ['linear'], ['zoom'], 5, 2, 6, 10];
    const [layer] = renderTile([line('road', {'line-width': width})], [feature('LineString')], 5.5);
    const path = layer.getSubLayerProps({id: 'linestrings'});
    const extension = path.extensions.find((e: unknown) => e instanceof ZoomPaintExtension);
    const texture = vi.spyOn(layer.props.zoomPaint, 'getTable').mockReturnValue({});
    const view = new OrthographicView();
    const draw = (zoom: number) => extension.draw.call({
      props: path,
      context: {device: {}, viewport: view.makeViewport({width: 64, height: 64, viewState: {zoom}})},
      state: {pathTesselator: {}},
      getModels: () => []
    }, {}, extension);

    try {
      draw(0);
      draw(5.625);
      const drawnWidths = texture.mock.calls.map(([, zoom, bucket]) =>
        texel(layer.props.zoomPaint.getValues(zoom, bucket ?? undefined), ZOOM_PAINT_WIDTH_ROW, 0)[0]
      );
      expect(drawnWidths).toEqual([6, 7]);
    } finally {
      texture.mockRestore();
    }
  });

  test('composite widths get a second sample and keep their triggers inside the step', () => {
    const features = [feature('LineString', {w0: 0, w1: 8})];
    const style = makeStyle([
      line('composite', {
        'line-width': ['interpolate', ['linear'], ['zoom'], 15, ['get', 'w0'], 16, ['get', 'w1']]
      }),
      line('fixed', {'line-width': ['get', 'w1']})
    ]);
    const [early] = renderTile(style, features, 15);
    const [later] = renderTile(style, features, 15.2);
    const [nextStep] = renderTile(style, features, 15.25);
    expect(valuesOf(early, 'getLineWidth')).toEqual([0, 8]);
    expect(nextPaintOf(early).map(({part, width}) => [part, width])).toEqual([[0, 2], [1, 8]]);
    expect(later.props.updateTriggers).toEqual(early.props.updateTriggers);
    expect(early.props.updateTriggers.getNextLinePaint[0]).toEqual(early.props.updateTriggers.getLineWidth);
    expect(nextStep.props.updateTriggers.getNextLinePaint).not.toEqual(early.props.updateTriggers.getNextLinePaint);
    expect(valuesOf(nextStep, 'getLineWidth')).toEqual([2, 8]);
    expect(nextPaintOf(nextStep).map(({width}) => width)).toEqual([4, 8]);
    expect(texel(valuesAt(early, 15.1), ZOOM_PAINT_INTERPOLATION_ROW, 0)[0]).toBeCloseTo(0.4, 6);
    expect(texel(valuesAt(early, 15.3), ZOOM_PAINT_INTERPOLATION_ROW, 0)[0]).toBe(1);
    expect(texel(valuesAt(early, 15.1), ZOOM_PAINT_INTERPOLATION_ROW, 1)[0]).toBe(0);
  });

  test('a composite fill and its outline share the feature-state trigger across both endpoints', () => {
    const style = makeStyle([
      fill('land', {
        'fill-color': '#000',
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, ['number', ['feature-state', 'alpha'], 0], 16, 1]
      })
    ]);
    const features = [{...feature('Polygon'), id: 1}];
    const [first] = renderTile(style, features, 15, true, {tiles: {land: {1: {alpha: 0}}}});
    const [second] = renderTile(style, features, 15.1, true, {tiles: {land: {1: {alpha: 0.5}}}});
    expect(valuesOf(first, 'getFillColor')).toEqual([[0, 0, 0, 0]]);
    expect(valuesOf(first, 'getNextFillColor')).toEqual([[0, 0, 0, 64]]);
    expect(valuesOf(second, 'getNextFillColor')).toEqual([[0, 0, 0, 159]]);
    expect(nextPaintOf(second).map(({color}) => color)).toEqual(valuesOf(second, 'getNextFillColor'));
    expect(second.props.updateTriggers.getNextFillColor).toEqual(second.props.updateTriggers.getFillColor);
    expect(second.props.updateTriggers.getNextLinePaint[1]).toEqual(second.props.updateTriggers.getLineColor);
    expect(second.props.updateTriggers.getNextFillColor).not.toEqual(first.props.updateTriggers.getNextFillColor);
    expect(second.props.data).toBe(first.props.data);
  });

  test('retains a fill that gains opacity inside the step', () => {
    const style = makeStyle([
      fill('land', {
        'fill-antialias': false,
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1]
      })
    ]);
    const features = [feature('Polygon')];
    const [layer] = renderTile(style, features, 15);
    expect(layer.props.filled).toBe(true);
    expect(layer.filterSubLayer({viewport: {zoom: 15}})).toBe(false);
    expect(layer.filterSubLayer({viewport: {zoom: 15.1}})).toBe(true);
    expect(layer.filterSubLayer({viewport: {zoom: 16}})).toBe(false);
    expect(renderTile(style, features, 15, false)).toEqual([]);
    expect(renderTile(style, features, 14.5)).toEqual([]);
  });

  test('uses a linear blend when the color and opacity have different curves', () => {
    const style = makeStyle([
      line('road', {
        'line-color': ['interpolate', ['exponential', 2], ['zoom'], 15, ['to-color', ['get', 'color']], 16, '#fff'],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1]
      })
    ]);
    const values = getZoomPaintValues(style.layers, 15.1);
    expect(texel(values, ZOOM_PAINT_INTERPOLATION_ROW, 0)[1]).toBeCloseTo(0.4, 6);
    expect(texel(values, ZOOM_PAINT_LINE_COLOR_ROW, 0)[3]).toBe(-1);
  });

  test('holds a composite line color step while opacity interpolates', () => {
    const style = makeStyle([
      line('road', {
        'line-color': ['step', ['zoom'], ['to-color', ['get', 'color']], 15.25, '#00f'],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 1]
      })
    ]);
    const features = [feature('LineString', {color: '#f00'})];
    const [layer] = renderTile(style, features, 15);
    const [next] = renderTile(style, features, 15.25);
    expect(valuesOf(layer, 'getLineColor')).toEqual([[255, 0, 0, 0]]);
    expect(nextPaintOf(layer).map(({color}) => color)).toEqual([[255, 0, 0, 64]]);
    expect(texel(valuesAt(layer, 15.05), ZOOM_PAINT_INTERPOLATION_ROW, 0)[1]).toBeCloseTo(0.2);
    expect(valuesOf(next, 'getLineColor')).toEqual([[0, 0, 255, 64]]);
  });

  test('keeps the trigger of the packed paint stable until an endpoint changes', () => {
    const style = makeStyle([
      line('road', {
        'line-dasharray': [2, 1],
        'line-width': ['get', 'width'],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 15, ['get', 'opacity'], 16, 1]
      })
    ]);
    const features = [feature('LineString', {width: 4, opacity: 0.25})];
    const [first] = renderTile(style, features, 15);
    const [same] = renderTile(style, features, 15);
    const [next] = renderTile(style, features, 15.25);
    const trigger = (layer: any) => layer.props.updateTriggers.getNextLinePaint;
    expect(nextPaintOf(first)).toEqual([{part: 0, width: 4, offset: [0, 0, 0], color: [0, 0, 0, 112]}]);
    expect(nextPaintOf(same)).toEqual(nextPaintOf(first));
    expect(trigger(same)).toEqual(trigger(first));
    expect(nextPaintOf(next)).not.toEqual(nextPaintOf(first));
    expect(trigger(next)).not.toEqual(trigger(first));
    style.layers[0].paint['line-width'] = ['*', 2, ['get', 'width']];
    const [edited] = renderTile(style, features, 15);
    expect(nextPaintOf(edited)[0].width).toBe(8);
    expect(trigger(edited)).not.toEqual(trigger(first));
  });

  test('a per-feature width stays in the attribute, with a part width of 1', () => {
    const styleLayers = [line('a', {'line-width': ['get', 'w']}), line('b', {'line-width': 4})];
    const [layer] = renderTile(styleLayers, [feature('LineString', {w: 7})], 12);
    expect(valuesOf(layer, 'getLineWidth')).toEqual([7, 1]);
    expect(layer.props.zoomPaintBucket).toBeNull();
    const values = valuesAt(layer, 12);
    expect(texel(values, ZOOM_PAINT_WIDTH_ROW, 0)[0]).toBe(1);
    expect(texel(values, ZOOM_PAINT_WIDTH_ROW, 1)[0]).toBe(4);
  });

  test("a sublayer's props do not change across a zoom step", () => {
    const features = [feature('LineString'), feature('Polygon')];
    const style = makeStyle([
      line('a', {'line-width': ZOOM_WIDTH}),
      line('b', {'line-width': ZOOM_WIDTH, 'line-color': '#ff0000'}),
      fill('c', {'fill-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0, 14, 1]})
    ]);
    const early = renderTile(style, features, 12);
    const late = renderTile(style, features, 12.25);
    expect(late.map(layer => layer.id)).toEqual(early.map(layer => layer.id));
    late.forEach((layer, index) => {
      const before = early[index].props;
      expect(layer.props.data).toBe(before.data);
      expect(layer.props.zoomPaint).toBe(before.zoomPaint);
      // Constants, which deck.gl compares by value.
      for (const key of ['getLineWidth', 'getLineColor', 'getFillColor']) {
        expect(layer.props[key], key).toEqual(before[key]);
      }
      expect(layer.props.updateTriggers).toEqual(before.updateTriggers);
    });
    // Only the values change.
    expect(valuesAt(late[0], 12.25)).not.toEqual(valuesAt(late[0], 12));
  });

  test('evaluates again when a paint value is replaced', () => {
    const style = makeStyle([line('a', {'line-width': 2}), line('b', {'line-width': 3})]);
    const [layer] = renderTile(style, [feature('LineString')], 12);
    const before = valuesAt(layer, 12);
    expect(valuesAt(layer, 12.1)).toBe(before);
    style.layers[0].paint['line-width'] = 5;
    const after = valuesAt(layer, 12);
    expect(texel(after, ZOOM_PAINT_WIDTH_ROW, 0)[0]).toBe(5);
  });

  test('a fill color that is per feature keeps the attribute', () => {
    const styleLayers = [
      // Without antialiasing outlines, which draw a fill alone.
      fill('a', {
        'fill-color': ['match', ['get', 'k'], 'x', '#ff0000', '#0000ff'],
        'fill-antialias': false
      }),
      fill('b', {'fill-color': '#00ff00', 'fill-antialias': false})
    ];
    const [layer] = renderTile(styleLayers, [feature('Polygon', {k: 'x'})], 12);
    expect(valuesOf(layer, 'getFillColor')).toEqual([
      [255, 0, 0, 255],
      [0, 0, 0, 0]
    ]);
    const values = valuesAt(layer, 12);
    expect(texel(values, ZOOM_PAINT_FILL_COLOR_ROW, 0)[3]).toBe(-1);
    expect(texel(values, ZOOM_PAINT_FILL_COLOR_ROW, 1)).toEqual([0, 1, 0, 1]);
  });

  test('colors of one style layer stay unrounded, as deck.gl draws a layer-wide constant', () => {
    // hsl(0, 0%, 50%) is 127.5 gray.
    const gray = 'hsl(0, 0%, 50%)';
    const alone = getZoomPaintValues([fill('a', {'fill-color': gray}) as any], 12);
    expect(texel(alone, ZOOM_PAINT_FILL_COLOR_ROW, 0)[0]).toBeCloseTo(127.5 / 255, 6);
    const same = getZoomPaintValues(
      [fill('a', {'fill-color': gray}), fill('b', {'fill-color': gray})] as any,
      12
    );
    expect(texel(same, ZOOM_PAINT_FILL_COLOR_ROW, 1)[0]).toBeCloseTo(127.5 / 255, 6);
    const mixed = getZoomPaintValues(
      [fill('a', {'fill-color': gray}), fill('b', {'fill-color': '#000'})] as any,
      12
    );
    expect(texel(mixed, ZOOM_PAINT_FILL_COLOR_ROW, 0)[0]).toBeCloseTo(128 / 255, 6);
  });

  test('the CPU path keeps the paint in attributes', () => {
    const paint = {'line-width': ZOOM_WIDTH, 'line-offset': ZOOM_WIDTH, 'line-blur': ZOOM_WIDTH};
    const [layer] = renderTile([line('a', paint)], [feature('LineString')], 12, false);
    expect(layer.props.zoomPaint).toBeUndefined();
    expect(layer.props.getLineWidth).toBe(3);
    expect(layer.props.getOffset).toEqual([3, 0, 3]);
    const [blurred] = renderTile([line('a', {'line-blur': ZOOM_WIDTH})], [feature('LineString')], 12, false);
    expect(blurred.props.getBlur).toBe(3);
  });

  test.each(['fill', 'line'])('a translated %s takes its offset at the zoom of each frame', type => {
    const byZoom = (from: unknown, to: unknown) => ['interpolate', ['linear'], ['zoom'], 10, from, 14, to];
    const createStyle = (translate: unknown) => makeStyle([
      {id: 'a', type, paint: {[`${type}-color`]: byZoom('#000000', '#ffffff'), [`${type}-translate`]: translate}}
    ]);
    const shape = feature(type === 'fill' ? 'Polygon' : 'LineString');
    const style = createStyle(byZoom(['literal', [0, 0]], ['literal', [8, -4]]));
    const [layer] = renderTile(style, [shape], 12);
    const [next] = renderTile(style, [shape], 12.25);
    const row = type === 'fill' ? ZOOM_PAINT_FILL_COLOR_ROW : ZOOM_PAINT_LINE_COLOR_ROW;
    expect(texel(valuesAt(layer, 12), row, 0)).toEqual([0.5, 0.5, 0.5, 1]);
    expect(layer.props.fillTranslateAtZoom(12.1)).toEqual([expect.closeTo(4.2, 5), expect.closeTo(-2.1, 5)]);
    // The same function at the next step, so that the layer does not change.
    expect(next.props.fillTranslateAtZoom).toBe(layer.props.fillTranslateAtZoom);
    expect(next.props.fillTranslate).toEqual(layer.props.fillTranslate);
    // On WebGPU too, also if no other value depends on the zoom.
    const [webgpu] = renderTile(
      makeStyle([{id: 'a', type, paint: {[`${type}-translate`]: style.layers[0].paint[`${type}-translate`]}}]),
      [shape], 12, true, undefined, {webgpuDevice: true}
    );
    expect(webgpu.props.fillTranslateAtZoom?.(12.1)).toEqual([expect.closeTo(4.2, 5), expect.closeTo(-2.1, 5)]);
    // Also if the other paint is in attributes. An offset without a zoom is a value.
    const [cpu] = renderTile(style, [shape], 12.1, false);
    expect(cpu.props.zoomPaint).toBeUndefined();
    expect(cpu.props.fillTranslateAtZoom).toBe(layer.props.fillTranslateAtZoom);
    const [constant] = renderTile(createStyle([1, 2]), [shape], 12);
    expect(constant.props.fillTranslateAtZoom).toBeNull();
    expect(constant.props.fillTranslate).toEqual([1, 2]);
  });
});

describe('the offset, the gap and the blur of a line take their values from the texture', () => {
  const ZOOM_GAP = ['interpolate', ['linear'], ['zoom'], 10, 2, 14, 10];
  const FEATURE_GAP = ['interpolate', ['linear'], ['zoom'], 15, 0, 16, ['get', 'gap']];

  test('values of all features, at the exact zoom', () => {
    const paint = {
      'line-width': ZOOM_WIDTH, 'line-offset': -3, 'line-gap-width': ZOOM_GAP, 'line-blur': 0.5
    };
    const [layer] = renderTile([line('a', paint)], [feature('LineString')], 12);
    expect(layer.props.getLineWidth).toBe(1);
    expect(layer.props.getOffset).toEqual([0, 0, 0]);
    expect(layer.props.getBlur).toBeUndefined();
    expect(texel(valuesAt(layer, 12), ZOOM_PAINT_WIDTH_ROW, 0)).toEqual([3, -3, 6, 0.5]);
    const between = texel(valuesAt(layer, 12.1), ZOOM_PAINT_WIDTH_ROW, 0);
    [3.1, -3, 6.2, 0.5].forEach((value, index) => expect(between[index]).toBeCloseTo(value, 5));
    expect(texel(valuesAt(layer, 12.1), ZOOM_PAINT_LINE_INTERPOLATION_ROW, 0)).toEqual([0, 0, 0, 0]);
  });

  test('values of each feature blend between two steps, next to the values of all features', () => {
    const paint = {'line-width': 2, 'line-offset': ['get', 'offset'], 'line-gap-width': FEATURE_GAP, 'line-blur': 4};
    const features = [feature('LineString', {offset: 3, gap: 8}), feature('LineString', {offset: -1, gap: 16})];
    const [layer] = renderTile([line('a', paint)], features, 15.25);
    // The width and the blur are in the texture.
    expect(valuesOf(layer, 'getLineWidth')).toEqual([1, 1]);
    expect(valuesOf(layer, 'getOffset')).toEqual([[3, 2, 0], [-1, 4, 0]]);
    expect(nextPaintOf(layer).map(({offset}) => offset[1])).toEqual([4, 8]);
    expect(layer.props.updateTriggers.getNextLinePaint[2]).toEqual(layer.props.updateTriggers.getOffset);
    const values = valuesAt(layer, 15.35);
    expect(texel(values, ZOOM_PAINT_WIDTH_ROW, 0)).toEqual([2, 0, 0, 4]);
    const factors = texel(values, ZOOM_PAINT_LINE_INTERPOLATION_ROW, 0);
    [0, 0.4, 0, 0].forEach((value, index) => expect(factors[index]).toBeCloseTo(value, 5));
  });

  test.each([false, true])('the paint of a step, for a line without a free attribute (webgpu: %s)', webgpuDevice => {
    const features = [feature('LineString', {gap: 8})];
    const hasZoomPaint = (paint: Record<string, unknown>, extensions: unknown[] = []) => {
      const layers = [line('a', paint)];
      // The application gives an extension to all style layers, or to one.
      const [shared, own] = [[extensions], [[], {extensions}]].map(([all, extraProps]) =>
        renderTile(layers, features, 15.25, true, undefined, {
          webgpuDevice, extensions: [new ClipExtension(), ...(all as unknown[])]
        }, extraProps as Record<string, unknown> | undefined)[0].props.zoomPaint
      );
      expect(Boolean(shared)).toBe(Boolean(own));
      return Boolean(shared);
    };
    const all = {'line-width': FEATURE_GAP, 'line-offset': 2, 'line-dasharray': [2, 1]};
    const {'line-dasharray': _dashes, ...offset} = all;
    const {'line-offset': _offset, ...dashed} = all;
    const blurred = {'line-width': FEATURE_GAP, 'line-blur': ['get', 'gap']};
    // A mask takes no attribute.
    const [mask, filter] = [new MaskExtension(), new DataFilterExtension({filterSize: 1})];
    // It takes one attribute for the values, and one for the categories.
    const categories = new DataFilterExtension({filterSize: 1, categorySize: 1});
    for (const paint of [offset, dashed, blurred]) {
      expect(hasZoomPaint(paint, [mask, filter])).toBe(true);
      expect(hasZoomPaint(paint, [categories])).toBe(false);
    }
    expect(hasZoomPaint(all)).toBe(true);
    expect(hasZoomPaint(all, [filter])).toBe(false);
    // Paint that is the same for all features needs no attribute.
    expect(hasZoomPaint({...all, 'line-width': ZOOM_WIDTH}, [categories])).toBe(true);
    expect(hasZoomPaint({'line-width': FEATURE_GAP, 'line-blur': 1}, [categories])).toBe(true);
  });

  test.each([false, true])('a line without a free attribute draws alone (webgpu: %s)', webgpuDevice => {
    const paint = {'line-width': ZOOM_WIDTH, 'line-dasharray': [2, 1], 'line-blur': 1};
    const layers = [line('a', paint), line('b', paint)];
    const getOptions = (extension: unknown) =>
      renderTile(layers, [feature('LineString')], 12, true, undefined, {
        webgpuDevice, extensions: [new ClipExtension(), extension]
      }).map(layer => layer.props.extensions.find((other: unknown) => other instanceof ZoomPaintExtension).opts);
    expect(getOptions(new DataFilterExtension({filterSize: 1}))).toEqual([{composite: false, singleStyle: false}]);
    const alone = {composite: false, singleStyle: true};
    expect(getOptions(new DataFilterExtension({filterSize: 1, categorySize: 1}))).toEqual([alone, alone]);
  });

  test.each([false, true])(
    'a dashed line with paint of each feature and a solid one share a sublayer and the texture (webgpu: %s)',
    webgpuDevice => {
      const tileProps = {webgpuDevice, extensions: [new ClipExtension(), new DataFilterExtension({filterSize: 1})]};
      const dashed = line('dashed', {'line-width': FEATURE_GAP, 'line-dasharray': [2, 1]});
      // It has no width at this step.
      const solid = line('solid', {'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 8]});
      for (const layers of [[dashed, solid], [solid, dashed]]) {
        const sublayers = renderTile(layers, [feature('LineString', {gap: 8})], 15, true, undefined, tileProps);
        expect(sublayers.map(layer => layer.props.styleLayerIds)).toEqual([layers.map(({id}) => id)]);
        expect(sublayers[0].props.zoomPaint).toBeDefined();
      }
    }
  );

  test('a gradient line without a width at a step needs the attributes that it needs later', () => {
    const style = makeStyle([line('a', {
      'line-gradient': ['interpolate', ['linear'], ['line-progress'], 0, '#ff0000', 1, '#0000ff'],
      'line-width': ['interpolate', ['linear'], ['zoom'], 15, 0, 16, 8],
      'line-opacity': ['interpolate', ['linear'], ['zoom'], 15, ['get', 'opacity'], 16, 1]
    })]);
    const data = {type: 'FeatureCollection', features: []};
    style.sources = {tiles: {type: 'geojson', data, lineMetrics: true}};
    const render = (extensions: unknown[]) =>
      renderTile(style, [feature('LineString', {opacity: 0.5})], 15, true, undefined, {
        extensions: [new ClipExtension(), ...extensions]
      }).filter(Boolean);
    const [layer] = render([]);
    expect(layer.props.lineGradientImage).toBeDefined();
    expect(layer.props.getNextLinePaint).toBeTypeOf('function');
    // No attribute is free for the opacity, so the line has the paint of the step: no width.
    expect(render([new DataFilterExtension({filterSize: 1, categorySize: 1})])).toEqual([]);
  });

  test.each([false, true])(
    'the paint of the application replaces it, and other props do not (webgpu: %s)',
    webgpuDevice => {
      const hasZoomPaint = (extraProps: Record<string, unknown>) => {
        const style = [line('a', {'line-width': ZOOM_WIDTH, 'line-offset': 2})];
        const [layer] = renderTile(
          style, [feature('LineString')], 12, true, undefined, {webgpuDevice, extensions: [new ClipExtension()]}, extraProps
        );
        return Boolean(layer.props.zoomPaint);
      };
      expect(hasZoomPaint({pickable: true})).toBe(true);
      expect(hasZoomPaint({extensions: [new MaskExtension()], maskId: 'mask'})).toBe(true);
      for (const props of [
        {getLineColor: [255, 0, 0]}, {getFillColor: [255, 0, 0]}, {getLineWidth: 3},
        {lineWidthMinPixels: 3}, {lineWidthMaxPixels: 3}
      ]) {
        expect(hasZoomPaint(props)).toBe(false);
      }
    }
  );

  test('a blur is the same for all lines of a batch', () => {
    const paint = {'line-width': ZOOM_WIDTH, 'line-blur': ZOOM_GAP};
    const [layer] = renderTile([line('a', paint), line('b', paint)], [feature('LineString')], 12);
    expect(valuesOf(layer, 'getStylePart')).toEqual([0, 1]);
    expect(layer.props.getBlur).toBe(0);
    expect(layer.props.zoomPaint.getBlur(12.1, undefined)).toBeCloseTo(6.2, 5);
  });

  test('a gradient takes the opacity, not the color', () => {
    const opacity = ['interpolate', ['linear'], ['zoom'], 10, 0, 14, 1];
    const paint = {'line-color': '#ff0000', 'line-opacity': opacity};
    const style = [line('a', paint)] as any[];
    const zoomPaintContext = new ZoomPaintContext();
    const colorOf = (hasImageColors: boolean) => texel(
      zoomPaintContext.get(style, hasImageColors).getValues(12), ZOOM_PAINT_LINE_COLOR_ROW, 0
    );
    expect(colorOf(false)).toEqual([1, 0, 0, Math.fround(128 / 255)]);
    expect(colorOf(true)).toEqual([1, 1, 1, Math.fround(128 / 255)]);
  });

  test.each([
    [0, 0],
    [1, 0x3c00],
    [-2, 0xc000],
    [0.5, 0x3800],
    [65504, 0x7bff],
    [1e6, 0x7bff],
    [2 ** -14, 0x0400],
    [2 ** -24, 0x0001],
    [2047.9, 0x6800]
  ])('packs %s as a 16-bit float', (value, bits) => {
    expect(getFloat16Bits(value)).toBe(bits);
  });

  test('packs the paint of a path into four integers', () => {
    const packed = packNextLinePaint(63, 1.7, [-2.5, 12.25, 0.75], [255, 0, 17, 200]);
    for (const value of packed) {
      expect(value).toBe(new Uint32Array([value])[0]);
    }
    expect(unpackPaint(packed)).toEqual({
      part: 63, width: Math.fround(1.7), offset: [-2.5, 12.25, 0.75], color: [255, 0, 17, 200]
    });
    // The least and the greatest value of each part of the integers.
    const largest = packNextLinePaint(0xffff, 0, [-65504, -65504, 0], [255, 255, 255, 255]);
    expect(unpackPaint(largest)).toEqual({
      part: 0xffff, width: 0, offset: [-65504, -65504, 0], color: [255, 255, 255, 255]
    });
  });
});

describe('zoom paint textures', () => {
  function fakeDevice() {
    const textures: any[] = [];
    const device: any = {
      textures,
      createTexture: vi.fn(() => {
        const texture = {device, writeData: vi.fn(), destroy: vi.fn()};
        textures.push(texture);
        return texture;
      })
    };
    return device;
  }

  test('are created once per device and written when the values change', () => {
    const zoomPaintContext = new ZoomPaintContext();
    const styleLayers = [line('a', {'line-width': ZOOM_WIDTH})] as any[];
    const zoomPaint = zoomPaintContext.get(styleLayers);
    expect(zoomPaintContext.get(styleLayers)).toBe(zoomPaint);
    const device = fakeDevice();
    const texture = zoomPaint.getTable(device, 12) as any;
    expect(zoomPaint.getTable(device, 12)).toBe(texture);
    expect(texture.writeData).toHaveBeenCalledTimes(1);
    zoomPaint.getTable(device, 12.1);
    expect(zoomPaint.getTable(device, 12.1)).toBe(texture);
    expect(texture.writeData).toHaveBeenCalledTimes(2);
    expect(device.createTexture).toHaveBeenCalledTimes(1);

    const other = fakeDevice();
    zoomPaint.getTable(other, 12.1);
    expect(texture.destroy).toHaveBeenCalled();
    expect(other.createTexture).toHaveBeenCalledTimes(1);
  });

  test('are apart for each zoom step, as the tiles of two steps can draw in one frame', () => {
    const zoomPaintContext = new ZoomPaintContext();
    const device = fakeDevice();
    const zoomPaint = zoomPaintContext.get([line('a', {'line-width': ZOOM_WIDTH})] as any[]);
    const getTables = (zooms: number[]) => zooms.map(zoom => zoomPaint.getTable(device, zoom) as any);
    // A step, the next one, and one after a jump of one zoom level.
    const steps = getTables([12.1, 12.3, 13.1]);
    expect(new Set(steps).size).toBe(3);
    getTables([12.1, 12.3, 13.1, 12.1]).forEach((table, index) => expect(table).toBe(steps[index % 3]));
    for (const {writeData} of steps) {
      expect(writeData).toHaveBeenCalledTimes(1);
    }
    // There are four tables. A new step takes that of the step that was not used for the longest time.
    const [fourth, fifth] = getTables([13.3, 13.6]);
    expect(steps).not.toContain(fourth);
    expect(fifth).toBe(steps[1]);
    expect(fifth.writeData).toHaveBeenCalledTimes(2);
    // Paint that does not depend on the zoom has one table.
    const constant = zoomPaintContext.get([line('b', {'line-width': 2})] as any[]);
    expect(constant.getTable(device, 12.3)).toBe(constant.getTable(device, 12.1));
    zoomPaintContext.destroy();
    expect(device.textures).toHaveLength(5);
    for (const {destroy} of device.textures) {
      expect(destroy).toHaveBeenCalledTimes(1);
    }
  });

  test('are destroyed with the tile layer, or when a new style replaces their style layers', () => {
    const zoomPaintContext = new ZoomPaintContext();
    const device = fakeDevice();
    const first = zoomPaintContext.get([line('a', {})] as any[]);
    first.getTable(device, 12);
    // The same ids in a new style.
    const second = zoomPaintContext.get([line('a', {})] as any[]);
    expect(second).not.toBe(first);
    expect(device.textures[0].destroy).toHaveBeenCalled();
    second.getTable(device, 12);
    const third = zoomPaintContext.get([line('b', {})] as any[]);
    third.getTable(device, 12);
    zoomPaintContext.destroy();
    expect(device.textures[1].destroy).toHaveBeenCalled();
    expect(device.textures[2].destroy).toHaveBeenCalled();
  });

  test('of style layers no sublayer draws any more are destroyed at the next style change', () => {
    const zoomPaintContext = new ZoomPaintContext();
    const device = fakeDevice();
    zoomPaintContext.setStyle('first');
    zoomPaintContext.get([line('a', {})] as any[]).getTable(device, 12);
    // A new style without 'a': its sublayers ask for 'b' only.
    zoomPaintContext.setStyle('second');
    const b = [line('b', {})] as any[];
    zoomPaintContext.get(b).getTable(device, 12);
    expect(device.textures[0].destroy).not.toHaveBeenCalled();
    // At the next change, 'a' was not asked for since the previous one; 'b' was.
    zoomPaintContext.setStyle('third');
    expect(device.textures[0].destroy).toHaveBeenCalled();
    zoomPaintContext.get(b);
    zoomPaintContext.setStyle('fourth');
    expect(device.textures[1].destroy).not.toHaveBeenCalled();
    // The same style changes nothing.
    zoomPaintContext.setStyle('fourth');
    zoomPaintContext.setStyle('fourth');
    expect(device.textures[1].destroy).not.toHaveBeenCalled();
  });

  test("follow the vector tile layer's style layers", () => {
    const layers = [{id: 'a', type: 'line', source: 'tiles', 'source-layer': 'road', paint: {}}];
    const styleDefinition: any = {
      version: 8,
      sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
      layers
    };
    const layer: any = getBasemapLayers({
      idPrefix: 'test',
      mode: 'map',
      zoom: 12,
      styleDefinition
    }).find((candidate: any) => candidate.id === 'test-tiles');
    layer.context = {viewport: {zoom: 12}};
    layer.state = {tilesetViews: new Map(), tileLayers: new Map()};
    const setStyle = vi.spyOn(ZoomPaintContext.prototype, 'setStyle');
    try {
      layer.renderSubLayers({
        ...layer.props,
        id: 'tile',
        data: [],
        tile: {id: '0-0-12', index: {x: 0, y: 0, z: 12}}
      });
      expect(setStyle).toHaveBeenCalledWith(layers);
    } finally {
      setStyle.mockRestore();
    }
  });
});

describe('composite interpolation factors', () => {
  test.each([
    [['interpolate', ['linear'], ['zoom'], 15, ['get', 'w'], 16, 8], 0.5],
    [['interpolate', ['exponential', 2], ['zoom'], 15, ['get', 'w'], 16, 8], (2 ** 0.125 - 1) / (2 ** 0.25 - 1)],
    [['interpolate', ['cubic-bezier', 0, 0, 1, 0], ['zoom'], 15, ['get', 'w'], 16, 8], 0.125],
    [['step', ['zoom'], ['get', 'w'], 16, 8], 0],
    [{property: 'rank', base: 2, stops: [[{zoom: 15, value: 0}, 2], [{zoom: 16, value: 0}, 8]]}, (2 ** 0.125 - 1) / (2 ** 0.25 - 1)]
  ])('uses the outer zoom curve of %j', (value, expected) => {
    const property = compileStylePropertyValue('line-width', value);
    expect(property?.isZoomDependent).toBe(true);
    expect(property?.isFeatureDependent).toBe(true);
    const curve = property!.zoomInterpolation;
    expect(getZoomInterpolationFactor(curve, 15.125, 15, 15.25)).toBeCloseTo(expected, 6);
    expect(getZoomInterpolationFactor(curve, 14, 15, 15.25)).toBe(0);
    expect(getZoomInterpolationFactor(curve, 16, 15, 15.25)).toBe(curve ? 1 : 0);
  });
});
