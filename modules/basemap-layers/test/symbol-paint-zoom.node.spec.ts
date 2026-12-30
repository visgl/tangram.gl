// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** The shaders take the paint of symbols that depends on the zoom only, at the zoom of the view. */

import {WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {LabelCharactersLayer} from '../src/label-text-layer.ts';
import {getOutlineWidth, MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';
import {getCompiledStyleProperty} from '../src/style-expression.ts';
import {SYMBOL_PAINT_NAMES, SymbolPaint} from '../src/symbol-paint.ts';
import {SymbolPerspectiveExtension} from '../src/symbol-perspective-extension.ts';

type PaintValues = Record<string, unknown>;

/** A value that is `from` at zoom 4 and `to` at zoom 5. */
const byZoom = (from: unknown, to: unknown) => ['interpolate', ['linear'], ['zoom'], 4, from, 5, to];

const BY_ZOOM: PaintValues = {
  color: byZoom('#000000', '#ff0000'),
  opacity: byZoom(0, 1),
  'halo-color': byZoom('rgba(0, 0, 255, 0)', 'rgba(0, 0, 255, 1)'),
  'halo-width': byZoom(0, 4),
  'halo-blur': byZoom(2, 0)
};

describe('the uniforms of the paint of symbols', () => {
  /** The uniforms of a view at `zoom`. */
  function getUniforms(paint: PaintValues, zoom: number) {
    const styleLayer = {
      paint: Object.fromEntries(
        Object.entries(paint).map(([name, value]) => [`text-${name}`, value])
      )
    };
    const symbolPaint = new SymbolPaint(
      SYMBOL_PAINT_NAMES.map(name => getCompiledStyleProperty(styleLayer, `text-${name}`))
    );
    return symbolPaint.getUniforms(zoom);
  }

  test('have the values at the zoom of the view', () => {
    const {color, opacity, haloColor, haloSize, haloOpacity} = getUniforms(BY_ZOOM, 4.2);
    expect(color).toEqual([expect.closeTo(0.2), 0, 0, 1]);
    expect(haloColor).toEqual([0, 0, 1, expect.closeTo(0.2)]);
    // The data has a halo width of 1/16.
    expect(haloSize).toEqual([expect.closeTo(16 * 0.8), expect.closeTo(1.6)]);
    expect([opacity, haloOpacity]).toEqual([expect.closeTo(0.2), expect.closeTo(0.2)]);
  });

  test('do not change the values of the data for paint that is there', () => {
    expect(getUniforms({}, 4.2)).toEqual({
      color: [0, 0, 0, -1],
      opacity: 1,
      haloColor: [0, 0, 0, -1],
      haloSize: [1, 1],
      haloOpacity: 1
    });
  });

  test('hide a halo with a width of 0, and only the halo', () => {
    const paint = {'halo-width': byZoom(0, 1)};
    expect(getUniforms(paint, 4)).toMatchObject({opacity: 1, haloOpacity: 0});
    expect(getUniforms(paint, 4.1)).toMatchObject({opacity: 1, haloOpacity: 1});
  });

  test('hide symbols with an opacity below 0.1, as MapLibre GL JS does', () => {
    const paint = {opacity: byZoom(0, 1)};
    expect(getUniforms(paint, 4.09)).toMatchObject({opacity: 0, haloOpacity: 0});
    const {opacity, haloOpacity} = getUniforms(paint, 4.11);
    expect([opacity, haloOpacity]).toEqual([expect.closeTo(0.11), expect.closeTo(0.11)]);
  });
});

const FEATURE = {
  type: 'Feature',
  properties: {name: 'Label', color: '#00ff00', size: 2, one: 1},
  geometry: {type: 'Point', coordinates: [0.5, 0.5]}
};
const ATLAS = {
  id: 'default',
  image: 'https://example.com/sprite.png',
  mapping: getSpriteIconMapping({disc: {x: 0, y: 0, width: 32, height: 32, sdf: true}})
};

/** A layer with the same paint for its text and its icon, updated as deck.gl updates it. */
function updateLayer(
  paint: PaintValues,
  zoom: number,
  state: Record<string, any> = {},
  textSize = 16
): any {
  const styleLayer = {
    layout: {'text-field': '{name}', 'text-size': textSize, 'icon-image': 'disc'},
    paint: Object.fromEntries(
      ['text', 'icon'].flatMap(part =>
        Object.entries(paint).map(([name, value]) => [`${part}-${name}`, value])
      )
    )
  };
  const layer: any = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    data: [FEATURE],
    zoom,
    spriteAtlases: [ATLAS],
    styleLayer: state.styleLayer ?? styleLayer
  } as any);
  layer.context = {
    viewport: new WebMercatorViewport({width: 512, height: 512, longitude: 0, latitude: 0, zoom})
  };
  layer.state = state;
  state.styleLayer ??= styleLayer;
  layer.setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {dataChanged: !state.labelData}, oldProps: {}} as any);
  return layer;
}

/** The paint in the data of the text and of the icon, and its update triggers. */
function getDataPaint(layer: any) {
  const [icon, text] = layer.renderLayers();
  const {getColor, getSdfIcon, getSdfIconHaloColor} = layer.getIconUpdateTriggers();
  return {
    text: [layer.getLabelColor(FEATURE), layer.getLabelHalo(FEATURE)],
    icon: [
      layer.getIconColor(FEATURE),
      layer.getSdfIcon(FEATURE),
      layer.getIconHaloColor(FEATURE)
    ],
    triggers: [layer.getLabelUpdateTriggers().getColor, getColor, getSdfIcon, getSdfIconHaloColor],
    symbolPaints: [text.props.symbolPaint, icon.props.symbolPaint]
  };
}

describe('the data of symbols', () => {
  test('does not change with the zoom for paint that depends on the zoom only', () => {
    const state = {};
    const first = getDataPaint(updateLayer(BY_ZOOM, 4, state));
    expect(first.text[0]).toEqual([0, 0, 0, 255]);
    expect(first.text[1]).toMatchObject({outlineColor: [0, 0, 0, 255]});
    expect(first.icon).toEqual([[0, 0, 0, 255], [1, 1, 1 / 16, 1], [0, 0, 0, 255]]);
    const [text, icon] = first.symbolPaints;
    expect(text.getUniforms(4.2)).toEqual(icon.getUniforms(4.2));
    expect(text.getUniforms(4.2).opacity).toBeCloseTo(0.2);
    // The labels can wait some frames after a zoom step. Their paint does not wait.
    expect(text.getUniforms(4.3).opacity).toBeCloseTo(0.3);

    const next = getDataPaint(updateLayer(BY_ZOOM, 4.75, state));
    expect(next).toEqual(first);
    // The sublayers keep the same prop, so that deck.gl does not update them.
    expect(next.symbolPaints[0]).toBe(text);
    expect(next.symbolPaints[1]).toBe(icon);
    expect(text.getUniforms(4.8).opacity).toBeCloseTo(0.8);
  });

  test('has the rest of the paint, which the uniforms change', () => {
    const paint = {...BY_ZOOM, color: ['get', 'color'], 'halo-color': ['get', 'color'], opacity: 0.5};
    const {text, icon, symbolPaints} = getDataPaint(updateLayer(paint, 4));
    expect(text[0]).toEqual([0, 255, 0, 128]);
    expect(text[1]).toMatchObject({outlineColor: [0, 255, 0, 128]});
    expect(icon).toEqual([[0, 255, 0, 128], [1, 1, 1 / 16, 1], [0, 255, 0, 128]]);
    expect(symbolPaints[0].getUniforms(4.2)).toMatchObject({
      color: [0, 0, 0, -1],
      opacity: 1,
      haloSize: [expect.closeTo(16 * 0.8), expect.closeTo(1.6)]
    });
  });

  test('does not limit the halo of small text before the uniforms change it', () => {
    const paint = {'halo-width': byZoom(0, 1), 'halo-color': '#ff0000'};
    const textSize = 2;
    const layer = updateLayer(paint, 4, {}, textSize);
    const {outlineWidth} = layer.getLabelHalo(FEATURE);
    const [widthFactor] = layer.getSymbolPaint('text').getUniforms(4.25).haloSize;
    expect(outlineWidth * widthFactor).toBeCloseTo(getOutlineWidth(0.25, textSize));
    // `TextLayer` draws an outline of at most this width.
    expect(outlineWidth).toBeLessThan(layer.getFontSettings().radius / 2);
  });

  test.each([
    ['text and icons', 0.09, 0.1],
    ['the symbols of features', ['*', 0.09, ['get', 'one']], ['*', 0.1, ['get', 'one']]]
  ])('hides %s with an opacity below 0.1, as MapLibre GL JS does', (_, hidden, visible) => {
    const getAlphas = (opacity: unknown) => {
      const paint = {opacity, 'halo-color': '#ff0000', 'halo-width': 1};
      const {text, icon} = getDataPaint(updateLayer(paint, 4));
      return [text[0][3], text[1]?.outlineColor[3], icon[0][3], icon[2][3]];
    };
    expect(getAlphas(hidden)).toEqual([0, undefined, 0, 0]);
    expect(getAlphas(visible)).toEqual([26, 26, 26, 26]);
  });

  test.each([
    ['the zoom and the feature', ['get', 'size']],
    ['the zoom and the state of the feature', ['number', ['feature-state', 'size'], 2]]
  ])('changes at each zoom step for paint that depends on %s', (_, value) => {
    const paint = {
      opacity: byZoom(['/', value, 4], 1),
      'halo-width': byZoom(value, 4),
      'halo-color': '#ff0000'
    };
    const [first, same, next] = [4, 4.2, 4.5].map(zoom => getDataPaint(updateLayer(paint, zoom)));
    expect(first.symbolPaints).toEqual([null, null]);
    expect(first.text[0]).toEqual([0, 0, 0, 128]);
    expect(first.icon[1]).toEqual([1, 1, 2, 0]);
    expect(same).toEqual(first);
    expect(next.text[0]).toEqual([0, 0, 0, 191]);
    expect(next.icon[1]).toEqual([1, 1, 3, 0]);
    expect(next.triggers[0]).not.toBe(first.triggers[0]);
  });

  test('has no uniforms for paint that does not depend on the zoom', () => {
    const {text, symbolPaints} = getDataPaint(updateLayer({color: '#ff0000', opacity: 0.5}, 4));
    expect(text[0]).toEqual([255, 0, 0, 128]);
    expect(symbolPaints).toEqual([null, null]);
  });
});

test.each(['webgl', 'webgpu'])('characters of each size take the color of the paint on %s', type => {
  const layer: any = new LabelCharactersLayer({
    id: 'characters',
    data: [],
    extensions: [new SymbolPerspectiveExtension()]
  } as any);
  layer.state = {};
  layer.context = {
    device: {type},
    viewport: new WebMercatorViewport({width: 512, height: 512}),
    defaultShaderModules: [],
    defaultShaderPlugins: []
  };
  // The attribute for the color mode has the scale of a character, which can be below 0.5.
  const {vs, source} = layer.getShaders();
  expect(type === 'webgl' ? vs : source).toMatch(
    /vColor = symbolPerspective_getColor\((inp\.)?instanceColors, 1\.0\);/
  );
});
