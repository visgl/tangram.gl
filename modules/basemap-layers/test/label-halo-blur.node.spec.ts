// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {GlobeHorizonExtension} from '../src/globe-horizon-extension.ts';
import {getHaloBlurGamma, TextHaloBlurExtension} from '../src/text-halo-blur-extension.ts';

const ATLAS = {fontSize: 64, radius: 24};

const feature = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [0, 0]},
  properties: {layerName: 'place', rank: 2}
};

const WHITE_HALO = {'text-halo-color': '#ffffff', 'text-halo-width': 1};

function haloLayer(paint: Record<string, unknown>, zoom = 7.6, data: unknown[] = []): any {
  return new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout: {'text-field': 'Label'}, paint},
    zoom,
    data
  } as any);
}

/** Runs `updateState` outside deck.gl and returns the layer's text sublayers. */
function renderTextLayers(layer: any, dataChanged = true, context: any = {}): any[] {
  layer.context = context;
  layer.internalState = {subLayers: []} as any;
  layer.state = layer.state || {};
  layer.setState = (partial: Record<string, unknown>) => Object.assign(layer.state, partial);
  layer.updateState({changeFlags: {dataChanged}} as any);
  return layer.renderLayers().filter((sublayer: any) => /-text(-\d+)?$/.test(sublayer.id));
}

describe('text-halo-blur distance', () => {
  test('converts blur pixels to signed distance as MapLibre widens the halo edge', () => {
    // MapLibre fades the halo over 1.19 px per px of blur on each side of its edge. On 16 px text
    // from a 64 px atlas, that is 4.76 atlas pixels, and the distance field spans 24 atlas pixels.
    expect(getHaloBlurGamma(1, 16, ATLAS)).toBeCloseTo((1.19 * 4) / 24, 3);
    expect(getHaloBlurGamma(2, 16, ATLAS)).toBeCloseTo((2 * 1.19 * 4) / 24, 3);
  });

  test('the same blur is a smaller distance on larger text', () => {
    expect(getHaloBlurGamma(1, 32, ATLAS)).toBeCloseTo(getHaloBlurGamma(1, 16, ATLAS) / 2, 3);
  });

  test('no blur adds no distance', () => {
    expect(getHaloBlurGamma(0, 16, ATLAS)).toBe(0);
    expect(getHaloBlurGamma(-1, 16, ATLAS)).toBe(0);
    expect(getHaloBlurGamma(1, 0, ATLAS)).toBe(0);
  });
});

describe('label halo blur', () => {
  test('the default text-halo-blur of 0 keeps the halo sharp', () => {
    expect(haloLayer(WHITE_HALO).getLabelHalo(feature).outlineBlur).toBe(0);
  });

  test('text-halo-blur is evaluated per feature and converted for the text size', () => {
    const layer = haloLayer({...WHITE_HALO, 'text-halo-blur': ['/', ['get', 'rank'], 2]});
    expect(layer.getLabelHalo(feature).outlineBlur).toEqual(getHaloBlurGamma(1, 16, ATLAS));
  });

  test('a blur without a halo draws nothing', () => {
    const layer = haloLayer({'text-halo-color': '#ffffff', 'text-halo-blur': 2});
    expect(layer.getLabelHalo(feature)).toBeNull();
  });

  test('the text sublayer gets the blur and the blur extension', () => {
    const [text] = renderTextLayers(
      haloLayer({...WHITE_HALO, 'text-halo-blur': 1}, 7.6, [feature])
    );
    expect(text.props.textHaloBlurGamma).toEqual(getHaloBlurGamma(1, 16, ATLAS));
    expect(text.props.extensions.some((e: unknown) => e instanceof TextHaloBlurExtension)).toBe(
      true
    );
    // Beside the globe horizon extension, which every label sublayer has.
    expect(text.props.extensions.some((e: unknown) => e instanceof GlobeHorizonExtension)).toBe(
      true
    );
  });

  test.each(['webgl', 'webgpu'])('%s: one text sublayer draws halos with different blurs', type => {
    const features = [0, 1, 0, 1.05, 2].map(blur => ({
      ...feature,
      properties: {...feature.properties, blur}
    }));
    const layer = haloLayer({...WHITE_HALO, 'text-halo-blur': ['get', 'blur']}, 7.6, features);
    const texts = renderTextLayers(layer, true, {device: {type}});
    expect(texts).toHaveLength(1);
    const {data, labelHalos} = texts[0].props;
    // Each label has 8 values: its color, the width of its halo, then the blur.
    expect(
      layer.state.labelData.map((row: unknown) => labelHalos[data.indexOf(row) * 8 + 5])
    ).toEqual(
      features.map(({properties}) =>
        expect.closeTo(getHaloBlurGamma(properties.blur, 16, ATLAS), 6)
      )
    );
  });

  test('a zoom-dependent blur of the feature is re-evaluated at a new zoom step', () => {
    const paint = {...WHITE_HALO, 'text-halo-blur': ['step', ['zoom'], 0, 10, ['get', 'rank']]};
    const layer = haloLayer(paint, 8, [feature]);
    expect(renderTextLayers(layer)[0].props.textHaloBlurGamma).toBe(0);
    const zoomed = haloLayer(paint, 11, [feature]);
    zoomed.state = layer.state;
    expect(renderTextLayers(zoomed, false)[0].props.textHaloBlurGamma).toEqual(
      getHaloBlurGamma(2, 16, ATLAS)
    );
  });
});

describe('TextHaloBlurExtension', () => {
  const extension = new TextHaloBlurExtension();

  test('injects the blur into the outline alpha on WebGL', () => {
    const shaders: any = extension.getShaders.call({context: {device: {type: 'webgl'}}} as any);
    expect(shaders.modules.map((module: any) => module.name)).toEqual(['textHaloBlur']);
    expect(Object.keys(shaders.inject)).toEqual(['alpha = inBorder;']);
  });

  test('leaves the shaders unchanged on WebGPU', () => {
    expect(
      extension.getShaders.call({context: {device: {type: 'webgpu'}}} as any)
    ).toEqual({});
  });

  test('caps the blur when drawing, unless the layer draws style glyphs', () => {
    const set: unknown[] = [];
    for (const props of [
      {textHaloBlurGamma: 0.2},
      {textHaloBlurGamma: 0.2, textHaloBlurCapped: false}
    ]) {
      extension.draw.call(
        {
          context: {device: {type: 'webgl'}},
          props,
          setShaderModuleProps: (moduleProps: unknown) => set.push(moduleProps)
        } as any
      );
    }
    expect(set).toEqual([
      {textHaloBlur: {capped: 1}},
      {textHaloBlur: {capped: 0}}
    ]);
  });
});
