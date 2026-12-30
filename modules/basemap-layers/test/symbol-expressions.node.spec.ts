// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';

function feature(properties: Record<string, unknown>) {
  return {
    type: 'Feature',
    geometry: {type: 'Point', coordinates: [0, 0]},
    properties: {layerName: 'place', ...properties}
  };
}

function labelLayer(
  layout: Record<string, unknown>,
  paint: Record<string, unknown> = {},
  zoom = 7.6
) {
  return new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {layout, paint},
    zoom,
    textColor: [10, 20, 30, 255]
  } as any);
}

describe('text-field', () => {
  test('evaluates expressions per feature', () => {
    const layer = labelLayer({
      'text-field': ['concat', ['get', 'name'], ' (', ['get', 'ref'], ')']
    });
    expect(layer.getLabel(feature({name: 'A', ref: 'B'}) as any)).toBe('A (B)');
  });

  test('evaluates coalesce over feature properties', () => {
    const layer = labelLayer({'text-field': ['coalesce', ['get', 'name:en'], ['get', 'name']]});
    expect(layer.getLabel(feature({name: 'Local'}) as any)).toBe('Local');
    expect(layer.getLabel(feature({name: 'Local', 'name:en': 'English'}) as any)).toBe('English');
  });

  test('resolves legacy tokens in literal and zoom-stop values', () => {
    expect(labelLayer({'text-field': '{name} x'}).getLabel(feature({name: 'A'}) as any)).toBe(
      'A x'
    );
    const stops = {
      'text-field': {
        stops: [
          [0, '{name}'],
          [10, '{ref}']
        ]
      }
    };
    expect(labelLayer(stops, {}, 7).getLabel(feature({name: 'A', ref: 'B'}) as any)).toBe('A');
    expect(labelLayer(stops, {}, 11).getLabel(feature({name: 'A', ref: 'B'}) as any)).toBe('B');
  });

  test('does not resolve token syntax inside expression results', () => {
    const layer = labelLayer({'text-field': ['get', 'name']});
    expect(layer.getLabel(feature({name: '{ref}', ref: 'B'}) as any)).toBe('{ref}');
  });
});

describe('text-size', () => {
  test('evaluates data-driven sizes per feature', () => {
    const layer = labelLayer({'text-field': 'x', 'text-size': ['get', 'size']});
    expect(layer.getLabelSize(feature({size: 9}) as any)).toBe(9);
    expect(layer.getLabelSize(feature({size: 21}) as any)).toBe(21);
  });

  test('has the size at the next integer zoom in the data, which does not change before it', () => {
    const layout = {
      'text-field': 'x',
      'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10, 10, 20]
    };
    // At z8: 10 + (20 - 10) * (8 - 5) / 5.
    for (const zoom of [7, 7.6, 7.9]) {
      expect(labelLayer(layout, {}, zoom).getLabelSize(feature({}) as any)).toBe(16);
    }
  });
});

describe('text-color and text-opacity', () => {
  test('evaluates text-color per feature', () => {
    const layer = labelLayer(
      {'text-field': 'x'},
      {'text-color': ['match', ['get', 'class'], 'city', '#ff0000', '#0000ff']}
    );
    expect(layer.getLabelColor(feature({class: 'city'}) as any)).toEqual([255, 0, 0, 255]);
    expect(layer.getLabelColor(feature({class: 'town'}) as any)).toEqual([0, 0, 255, 255]);
  });

  test('applies text-opacity per feature', () => {
    const layer = labelLayer(
      {'text-field': 'x'},
      {'text-color': '#ff0000', 'text-opacity': ['get', 'o']}
    );
    expect(layer.getLabelColor(feature({o: 0.5}) as any)).toEqual([255, 0, 0, 128]);
  });

  test('applies text-opacity to the fallback color when text-color is not set', () => {
    const layer = labelLayer({'text-field': 'x'}, {'text-opacity': 0.5});
    expect(layer.getLabelColor(feature({}) as any)).toEqual([10, 20, 30, 128]);
  });
});

describe('update triggers', () => {
  const layout = {
    'text-field': ['get', 'name'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 5, 10, 10, 20],
    'symbol-sort-key': ['get', 'rank']
  };
  const paint = {'text-color': ['step', ['zoom'], ['get', 'color'], 8, '#ffffff']};

  test('re-evaluates only zoom-dependent label accessors when the zoom step changes', () => {
    const getTriggers = (zoom: number) => labelLayer(layout, paint, zoom).getLabelUpdateTriggers();
    const at = getTriggers(7.6);
    const getChanged = (zoom: number) =>
      Object.keys(at).filter(key => at[key] !== getTriggers(zoom)[key]).sort();
    // `text-offset` is in ems of `text-size`, which depends on zoom here. The text does not depend
    // on it.
    expect(getChanged(8.6)).toEqual(['getColor', 'getPixelOffset', 'getSize', 'getSizeRange']);
    // The shaders draw the size at each zoom up to the next integer zoom.
    expect(getChanged(7.75)).toEqual(['getColor']);
    expect(getChanged(7.7)).toEqual([]);
  });

  test('does not re-evaluate paint that depends on the zoom only', () => {
    const byZoom = {'text-color': ['step', ['zoom'], '#000000', 8, '#ffffff']};
    const getTrigger = (zoom: number) =>
      labelLayer(layout, byZoom, zoom).getLabelUpdateTriggers().getColor;
    expect(getTrigger(8.6)).toBe(getTrigger(7.6));
  });

  test('re-evaluates label placement when text-offset or text-anchor is edited', () => {
    const editable: Record<string, unknown> = {'text-field': 'A', 'text-offset': [0, 0.5]};
    const layer = labelLayer(editable, {}, 8);
    const before = layer.getLabelUpdateTriggers();
    editable['text-offset'] = [0, 1];
    editable['text-anchor'] = 'top';
    const after = layer.getLabelUpdateTriggers();
    expect(after.getPixelOffset).not.toEqual(before.getPixelOffset);
    expect(after.getTextAnchor).not.toEqual(before.getTextAnchor);
    expect(after.getAlignmentBaseline).not.toEqual(before.getAlignmentBaseline);
    expect(after.getText).toEqual(before.getText);
  });
});

describe('label defaults and invalid values', () => {
  test('text-color defaults to black without a textColor prop', () => {
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      styleLayer: {layout: {'text-field': 'x'}},
      zoom: 8
    } as any);
    expect(layer.getLabelColor(feature({}) as any)).toEqual([0, 0, 0, 255]);
  });

  test('an invalid text-field expression leaves the label empty instead of throwing', () => {
    const layer = labelLayer({'text-field': ['to-string', ['config', 'showLabels']]});
    expect(layer.getLabel(feature({name: 'A'}) as any)).toBeUndefined();
  });
});
