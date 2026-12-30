// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {
  createHaloTable,
  destroyHaloTable,
  LabelHaloExtension
} from '../src/label-halo-extension.ts';
import {getOutlineWidth, MVTLabelLayer} from '../src/mvt-label-layer.ts';

const feature = {
  type: 'Feature',
  geometry: {type: 'Point', coordinates: [0, 0]},
  properties: {layerName: 'place', rank: 2}
};

const WHITE_HALO = {'text-halo-color': '#ffffff', 'text-halo-width': 1};

function haloLayer(
  paint: Record<string, unknown>,
  zoom = 7.6,
  data: unknown[] = [],
  layout: Record<string, unknown> = {}
): any {
  return new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout: {'text-field': 'Label', ...layout}, paint},
    zoom,
    data
  } as any);
}

/** Runs `updateState` outside deck.gl and returns the layer's text sublayers. */
function renderTextLayers(layer: any, dataChanged = true): any[] {
  layer.context = {} as any;
  layer.internalState = {subLayers: []} as any;
  layer.state = layer.state || {};
  layer.setState = (partial: Record<string, unknown>) => Object.assign(layer.state, partial);
  layer.updateState({changeFlags: {dataChanged}} as any);
  return layer.renderLayers().filter((sublayer: any) => /-text(-\d+)?$/.test(sublayer.id));
}

/**
 * The halos that a text sublayer draws, one for each of `rows`: the color with an alpha of 0 to 1,
 * and the width in pixels around text of 16 pixels. Null for a label without a halo.
 */
function getDrawnHalos(text: any, rows: unknown[]): ({color: number[]; width: number} | null)[] {
  const {data, labelHalos} = text.props;
  return rows.map(row => {
    const start = data.indexOf(row) * 8;
    const [red, green, blue, alpha, width] = labelHalos.subarray(start, start + 5);
    const color = [red, green, blue].map(value => Math.round(value * 255));
    // The distance field spans 24 of the 64 pixels of a glyph.
    return alpha ? {color: [...color, alpha], width: (width * 24 * 16) / 64} : null;
  });
}

/** The label that a text sublayer draws for each of `rows`. */
function getDrawnTexts(text: any, rows: unknown[]): unknown[] {
  const {data, getText} = text.props;
  return rows.map(row => getText(row, {index: data.indexOf(row), data, target: []}));
}

function hasHaloTable(text: any): boolean {
  return text.props.extensions.some((extension: unknown) => extension instanceof LabelHaloExtension);
}

describe('label halo opacity', () => {
  test('a hidden label leaves no halo', () => {
    const layer = haloLayer({...WHITE_HALO, 'text-opacity': 0});
    expect(layer.getLabelColor(feature)[3]).toBe(0);
    expect(layer.getLabelHalo(feature)).toBeNull();
  });

  test('the halo fades with a data-driven text-opacity', () => {
    const layer = haloLayer({...WHITE_HALO, 'text-opacity': ['/', ['get', 'rank'], 4]});
    expect(layer.getLabelHalo(feature).outlineColor).toEqual([255, 255, 255, 128]);
  });

  test('keeps a faint halo faint', () => {
    // `rgba(255,255,255,0.004)` keeps a 0-255 alpha of 1.
    const faint = {'text-halo-color': 'rgba(255,255,255,0.004)', 'text-halo-width': 1};
    expect(haloLayer(faint).getLabelHalo(feature).outlineColor).toEqual([255, 255, 255, 1]);
    const translucent = {'text-halo-color': 'rgba(255,255,255,0.8)', 'text-halo-width': 1};
    expect(
      haloLayer({...translucent, 'text-opacity': 0.5}).getLabelHalo(feature).outlineColor
    ).toEqual([255, 255, 255, 102]);
  });
});

describe('label halo width', () => {
  test('converts text-halo-width pixels to a TextLayer outline width', () => {
    // A 1 px halo on 16 px text is 4 pixels of the 64 px atlas glyph, drawn at 0.75 per unit.
    expect(getOutlineWidth(1, 16)).toBeCloseTo(16 / 3, 9);
    // The same halo on text twice the size is half as wide relative to the glyph.
    expect(getOutlineWidth(1, 32)).toBeCloseTo(8 / 3, 9);
    expect(getOutlineWidth(2, 16)).toBeCloseTo(32 / 3, 9);
  });

  test('caps the halo at a quarter of the text size, as MapLibre does', () => {
    expect(getOutlineWidth(10, 16)).toEqual(getOutlineWidth(4, 16));
    expect(getOutlineWidth(4, 16)).toBeGreaterThan(getOutlineWidth(3, 16));
  });

  test('uses the text size of the feature', () => {
    const layer = haloLayer({...WHITE_HALO}, 7.6, [], {'text-size': 20});
    expect(layer.getLabelHalo(feature).outlineWidth).toEqual(getOutlineWidth(1, 20));
  });
});

describe('label halo wiring', () => {
  test('one halo draws one text sublayer with an outline', () => {
    const texts = renderTextLayers(haloLayer({...WHITE_HALO}, 7.6, [feature, feature]));
    expect(texts).toHaveLength(1);
    expect(texts[0].props.fontSettings.sdf).toBe(true);
    expect(texts[0].props.outlineWidth).toEqual(getOutlineWidth(1, 16));
    expect(texts[0].props.outlineColor).toEqual([255, 255, 255, 255]);
    // The background box is only for the collision pass, never a visible halo.
    expect(texts[0].props.getBackgroundColor).toEqual([0, 0, 0, 0]);
    expect(hasHaloTable(texts[0])).toBe(false);
  });

  test('without a halo the text has no outline', () => {
    const texts = renderTextLayers(haloLayer({'text-halo-color': '#ffffff'}, 7.6, [feature]));
    expect(texts).toHaveLength(1);
    expect(texts[0].props.outlineWidth).toBe(0);
    expect(hasHaloTable(texts[0])).toBe(false);
  });

  test('one text sublayer draws labels with different halos, each with its own', () => {
    const features = [1, 2, 0, 2.3].map((halo, index) => ({
      ...feature,
      properties: {...feature.properties, halo, green: index}
    }));
    const layer = haloLayer(
      {'text-halo-color': ['rgb', 255, ['get', 'green'], 0], 'text-halo-width': ['get', 'halo']},
      7.6,
      features
    );
    const texts = renderTextLayers(layer);
    const rows = layer.state.labelData;
    expect(texts.map(text => text.id)).toEqual(['labels-text']);
    const [text] = texts;
    expect(hasHaloTable(text)).toBe(true);
    // The layer draws a pass of halos. The table has their widths.
    expect(text.props.outlineWidth).toBeGreaterThan(0);
    expect(text.props.data).toEqual([...rows].reverse());
    expect(getDrawnTexts(text, rows)).toEqual(['Label', 'Label', 'Label', 'Label']);
    expect(getDrawnHalos(text, rows)).toEqual([
      {color: [255, 0, 0, 1], width: expect.closeTo(1, 5)},
      {color: [255, 1, 0, 1], width: expect.closeTo(2, 5)},
      null,
      {color: [255, 3, 0, 1], width: expect.closeTo(2.3, 5)}
    ]);
    // It also has the boxes that pick the labels.
    expect(text.props.background).toBe(true);
    expect(text.props.getColor).toBeTypeOf('function');
  });

  test('a zoom-dependent halo of the feature is re-evaluated at a new zoom step', () => {
    const paint = {
      'text-halo-color': '#ffffff',
      'text-halo-width': ['step', ['zoom'], 0, 10, ['get', 'rank']]
    };
    const layer = haloLayer(paint, 8, [feature]);
    expect(renderTextLayers(layer)[0].props.outlineWidth).toBe(0);
    const rows = layer.state.labelData;
    // deck.gl carries the state over to the layer with the new props; the tile data is unchanged.
    const zoomed = haloLayer(paint, 11, [feature]);
    zoomed.state = layer.state;
    expect(renderTextLayers(zoomed, false)[0].props.outlineWidth).toEqual(getOutlineWidth(2, 16));
    expect(zoomed.state.labelData).toBe(rows);
  });

  test('one text sublayer draws a tile where every label has its own halo', () => {
    const features = Array.from({length: 1000}, (_, index) => ({
      ...feature,
      properties: {...feature.properties, red: index % 256, green: index >> 8}
    }));
    const layer = haloLayer(
      {'text-halo-color': ['rgb', ['get', 'red'], ['get', 'green'], 9], 'text-halo-width': 1},
      7.6,
      features
    );
    const texts = renderTextLayers(layer);
    const rows = layer.state.labelData;
    expect(texts).toHaveLength(1);
    expect(getDrawnHalos(texts[0], rows).map(halo => halo!.color)).toEqual(
      features.map(({properties: {red, green}}) => [red, green, 9, 1])
    );
  });

  test('a hidden label among labels with halos has none', () => {
    const features = [1, 0, 0.5].map(opacity => ({
      ...feature,
      properties: {...feature.properties, opacity}
    }));
    const layer = haloLayer(
      {...WHITE_HALO, 'text-opacity': ['get', 'opacity']},
      7.6,
      features
    );
    const [text] = renderTextLayers(layer);
    expect(getDrawnHalos(text, layer.state.labelData)).toEqual([
      {color: [255, 255, 255, 1], width: expect.closeTo(1, 5)},
      null,
      {color: [255, 255, 255, expect.closeTo(0.5, 2)], width: expect.closeTo(1, 5)}
    ]);
  });

  test('fills the table again when the text gets another font atlas', () => {
    const features = [1, 2].map(halo => ({
      ...feature,
      properties: {...feature.properties, halo}
    }));
    const paint = {'text-halo-color': '#ffffff', 'text-halo-width': ['get', 'halo']};
    const layer = haloLayer(paint, 8, features);
    const [text] = renderTextLayers(layer);
    const next = haloLayer(paint, 8, features);
    next.state = layer.state;
    const settings = next.getFontSettings();
    // The distance field spans half as many pixels.
    next.getFontSettings = () => ({...settings, radius: settings.radius / 2});
    const [nextText] = renderTextLayers(next, false);
    const getWidths = ({props}: any) => [props.labelHalos[4], props.labelHalos[12]];
    expect(getWidths(nextText)).toEqual(getWidths(text).map(width => expect.closeTo(2 * width, 5)));
  });

  test('adds and removes the table when the halos of a layer change', () => {
    const features = [1, 2].map(halo => ({
      ...feature,
      properties: {...feature.properties, halo}
    }));
    const paint = {
      'text-halo-color': '#ffffff',
      'text-halo-width': ['step', ['zoom'], 1, 10, ['get', 'halo']]
    };
    const layer = haloLayer(paint, 8, features);
    expect(hasHaloTable(renderTextLayers(layer)[0])).toBe(false);
    const zoomed = haloLayer(paint, 11, features);
    zoomed.state = layer.state;
    const [text] = renderTextLayers(zoomed, false);
    expect(hasHaloTable(text)).toBe(true);
    const widths = getDrawnHalos(text, zoomed.state.labelData).map(halo => halo!.width);
    expect(widths).toEqual([expect.closeTo(1, 5), expect.closeTo(2, 5)]);
    const back = haloLayer(paint, 8, features);
    back.state = zoomed.state;
    const [last] = renderTextLayers(back, false);
    expect(hasHaloTable(last)).toBe(false);
    expect(last.props.outlineWidth).toEqual(getOutlineWidth(1, 16));
  });
});

describe('LabelHaloExtension', () => {
  /** Draws a character layer with halos, and returns the tables that it writes and binds. */
  function drawHalos(tables: (Float32Array | null)[], type = 'webgl') {
    const log: string[] = [];
    let created = 0;
    const makeTable = (kind: string) => (props: any) => {
      const id = `${kind} ${++created}`;
      log.push(`create ${id} ${props.byteLength ?? `${props.width}x${props.height}`}`);
      const write = (values: Float32Array) => log.push(`write ${id} ${values.length}`);
      return {
        id,
        destroy: () => log.push(`destroy ${id}`),
        ...(kind === 'texture' ? {writeData: write} : {write})
      };
    };
    const layer: any = {
      context: {
        device: {type, createTexture: makeTable('texture'), createBuffer: makeTable('buffer')}
      },
      state: {},
      setShaderModuleProps: ({labelHaloTable}: any) =>
        log.push(`bind ${labelHaloTable.labelHaloTable.id}`)
    };
    const extension = new LabelHaloExtension();
    for (const labelHalos of tables) {
      layer.props = {sdfRadius: 24, labelHalos, extensions: [extension]};
      extension.draw.call(layer, null, extension);
    }
    return {log, layer};
  }
  const halo = {color: [255, 0, 0, 255], width: 0.25, blur: 0.5};

  test('writes a table once, and makes a new one when its size changes', () => {
    const small = createHaloTable([halo, null]);
    const large = createHaloTable(Array.from({length: 600}, () => halo));
    const {log, layer} = drawHalos([small, small, small.slice(), large]);
    expect(log).toEqual([
      'create texture 1 1024x1',
      'write texture 1 4096',
      'bind texture 1',
      'bind texture 1',
      'write texture 1 4096',
      'bind texture 1',
      'destroy texture 1',
      'create texture 2 1024x2',
      'write texture 2 8192',
      'bind texture 2'
    ]);
    destroyHaloTable(layer);
    destroyHaloTable(layer);
    expect(log.slice(10)).toEqual(['destroy texture 2']);
  });

  test('uses a storage buffer on WebGPU', () => {
    const {log} = drawHalos([createHaloTable([halo])], 'webgpu');
    expect(log[0]).toBe('create buffer 1 16384');
  });

  test('adds its shader code to the glyphs only', () => {
    const extension = new LabelHaloExtension();
    const getShaders = (props: object) =>
      extension.getShaders.call({props, context: {device: {type: 'webgl'}}} as any, extension);
    expect(getShaders({sdfRadius: 24}).plugins).toHaveLength(1);
    expect(getShaders({})).toBeNull();
  });
});
