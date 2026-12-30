// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer';
import {getScreenHeights, getSymbolOrder} from '../src/symbol-order';

/** Names in draw order of the labels `[name, x, y, key]`, in tile coordinates. */
function getDrawnNames(layout: object, bearing = 0): string[] {
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    zoom: 8,
    styleLayer: {layout: {'text-field': ['get', 'name'], ...layout}}
  } as any);
  const labels: [string, number, number, number][] = [
    ['a', 0.5, 0.5, 2],
    ['b', 0.6, 0.3, 3],
    ['c', 0.2, 0.7, 1],
    ['d', 0.5, 0.5, 2]
  ];
  layer.state = {
    orderBearing: bearing,
    labelData: labels.map(([name, x, y, key]) => ({
      position: [x, y],
      __source: {object: {properties: {name, key}, geometry: {type: 'Point'}}}
    }))
  } as any;
  const rows = layer.getRows();
  const {labelData} = layer.state as any;
  const indices = layer.getDrawIndices();
  labelData.forEach((row: unknown, i: number) => expect(rows[indices[i]]).toBe(row));
  return rows.map((row: any) => row.__source.object.properties.name);
}

const OVERLAP = {'text-allow-overlap': true};
const KEY = {'symbol-sort-key': ['get', 'key']};

describe('the draw order of symbols', () => {
  test('keeps the first symbol on top where symbols cannot overlap', () => {
    expect(getDrawnNames({})).toEqual(['d', 'c', 'b', 'a']);
    expect(getDrawnNames(KEY)).toEqual(['d', 'c', 'b', 'a']);
  });

  test('is the height on the screen, the first of two equal ones on top', () => {
    expect(getDrawnNames(OVERLAP)).toEqual(['b', 'd', 'a', 'c']);
    expect(getDrawnNames(OVERLAP, 180)).toEqual(['c', 'd', 'a', 'b']);
    // East is at the top.
    expect(getDrawnNames(OVERLAP, 90)).toEqual(['b', 'd', 'a', 'c']);
    expect(getDrawnNames(OVERLAP, -90)).toEqual(['c', 'd', 'a', 'b']);
  });

  test('is that of the sort key or of the source where the style asks for it', () => {
    expect(getDrawnNames({...OVERLAP, ...KEY})).toEqual(['c', 'a', 'd', 'b']);
    expect(getDrawnNames({...OVERLAP, 'symbol-z-order': 'source'})).toEqual(['a', 'b', 'c', 'd']);
    expect(getDrawnNames({...OVERLAP, ...KEY, 'symbol-z-order': 'viewport-y'})).toEqual([
      'b',
      'd',
      'a',
      'c'
    ]);
  });

  test('follows the zoom level, and keeps the placement slot of each label', () => {
    const layer = (zoom: number, state: object) => {
      const result = new MVTLabelLayer({
        id: 'labels',
        config: {labels: true},
        tiles: [],
        zoom,
        styleLayer: {layout: {'text-field': 'a', ...OVERLAP}}
      } as any);
      result.state = state as any;
      return result;
    };
    // Both heights round to the same unit at zoom 2, and not at zoom 3.
    const labelData = [0, 1].map(i => ({
      position: [0, 0],
      world: [0.125, (4096 + i * 0.3) / 8192 / 4],
      __source: {object: {}}
    }));
    const state: any = {labelData, orderBearing: 0, placementSlotBase: 10};
    const near = layer(2, state);
    expect(near.getRows()).toEqual([labelData[1], labelData[0]]);
    const slots = labelData.map(near.getPlacementSlotAccessor() as any);
    const far = layer(3, state);
    expect(far.getRows()[0]).toBe(labelData[0]);
    expect(labelData.map(far.getPlacementSlotAccessor() as any)).toEqual(slots);
  });

  test('keeps the points of one feature in their order at one height', () => {
    const layer = new MVTLabelLayer({
      id: 'labels',
      config: {labels: true},
      zoom: 8,
      styleLayer: {layout: {'text-field': 'a', ...OVERLAP}}
    } as any);
    const [first, second] = [{}, {}];
    const labelData = [first, first, second].map((object, i) => ({
      position: [i / 4, 0.5],
      __source: {object}
    }));
    layer.state = {labelData, orderBearing: 0} as any;
    expect(layer.getRows().map(row => labelData.indexOf(row as any))).toEqual([2, 0, 1]);
  });

  test('is chosen as MapLibre chooses it', () => {
    expect(getSymbolOrder('viewport-y', false, false)).toBe('none');
    expect(getSymbolOrder(undefined, false, true)).toBe('viewport-y');
    expect(getSymbolOrder('source', true, true)).toBe('sort-key');
  });

  test('compares heights in a sixteenth of a pixel of the tile zoom', () => {
    const pixel = 1 / (512 * 2 ** 10);
    const [a, b, c] = getScreenHeights([[0, 0.5], [0, 0.5 + pixel / 64], [0, 0.5 + pixel]], 0, 10.7);
    expect(b).toBe(a);
    expect(c - a).toBe(16);
  });
});
