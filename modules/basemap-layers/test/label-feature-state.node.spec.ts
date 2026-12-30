// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import type {BasemapFeatureState} from '../src/feature-state.ts';
import {getBasemapLayers} from '../src/index.ts';
import type {SpriteAtlas} from '../src/sprite.ts';

// A label layer reads `["feature-state", ...]` in its paint. A change of a state changes the
// triggers of the accessors that read it, and keeps the rows, the text and the sizes: deck.gl then
// computes only the colors again, as MapLibre GL JS updates its paint arrays after
// `setFeatureState`.

const FEATURES = [1, 2].map(id => ({
  type: 'Feature',
  id,
  geometry: {type: 'Point', coordinates: [0.2 * id, 0.5]},
  properties: {layerName: 'place', name: `Place ${id}`, ref: `ref-${id}`}
}));

const hover = (on: unknown, off: unknown) => [
  'case',
  ['boolean', ['feature-state', 'hover'], false],
  on,
  off
];

const PAINT = {
  'text-color': hover('#ff0000', '#0000ff'),
  'text-opacity': hover(1, 0.5),
  'text-halo-color': hover('#ffff00', '#ffffff'),
  'text-halo-width': hover(3, 1),
  'icon-color': hover('#00ff00', '#000000'),
  'icon-opacity': hover(1, 0.5),
  'icon-halo-color': hover('#ff00ff', '#ffffff'),
  'icon-halo-width': hover(2, 1)
};

const ATLAS: SpriteAtlas = {
  id: 'default',
  image: 'https://sprites.example.com/sprite.png',
  mapping: {dot: {x: 0, y: 0, width: 16, height: 16, pixelRatio: 1, mask: true}}
};

/** The drawn tile, in the same list while it stays the same, as a vector tile layer passes it. */
const TILE = {id: 'a', index: {x: 0, y: 0, z: 8}};
const TILES = [{index: TILE.index, features: FEATURES, tile: TILE}];

/** A style with one symbol layer. */
function createStyle({
  promoteId,
  paint = PAINT
}: {promoteId?: unknown; paint?: Record<string, unknown>} = {}): any {
  return {
    version: 8,
    sources: {
      tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt'], promoteId}
    },
    layers: [
      {
        id: 'place',
        type: 'symbol',
        source: 'tiles',
        'source-layer': 'place',
        layout: {'text-field': ['get', 'name'], 'icon-image': 'dot'},
        paint
      }
    ]
  };
}

/** The label layer of one tile of a style (see `createStyle`). */
function getLabelLayer(style: any, featureState: BasemapFeatureState | null): any {
  const tileLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 8.1,
    featureState,
    spriteAtlases: [ATLAS],
    styleDefinition: style
  }).find(layer => layer.id === 'test-tiles');
  const [layer] = tileLayer.props.renderLabelLayers(
    new Map([[0, TILES]]),
    (id: string) => ({id, extensions: []}),
    new Set()
  );
  return layer;
}

/** Runs `updateState` outside deck.gl, carrying state over as deck.gl does between updates. */
function update(layer: any, state: Record<string, any> = {}): any {
  layer.context = {viewport: {}};
  layer.state = state;
  layer.setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {}} as any);
  return layer;
}

/** The props of the sublayers that draw the text and the icons of a label layer. */
function getDrawnProps(layer: any): {text: any; icons: any} {
  layer.internalState = {subLayers: []};
  const layers = layer.renderLayers();
  const getProps = (id: RegExp) => layers.find((other: any) => id.test(other.id)).props;
  return {text: getProps(/-text$/), icons: getProps(/-icons-/)};
}

const HOVER_2 = {tiles: {place: {2: {hover: true}}}};

describe('feature-state in the paint of a symbol layer', () => {
  test('colors, opacities and halos read the state of each feature', () => {
    const layer = update(getLabelLayer(createStyle(), HOVER_2));
    const read = (feature: any) => ({
      text: layer.getLabelColor(feature),
      halo: layer.getLabelHalo(feature).outlineColor,
      icon: layer.getIconColor(feature),
      iconHalo: layer.getIconHaloColor(feature)
    });
    expect(read(FEATURES[0])).toEqual({
      text: [0, 0, 255, 128],
      halo: [255, 255, 255, 128],
      icon: [0, 0, 0, 128],
      iconHalo: [255, 255, 255, 128]
    });
    expect(read(FEATURES[1])).toEqual({
      text: [255, 0, 0, 255],
      halo: [255, 255, 0, 255],
      icon: [0, 255, 0, 255],
      iconHalo: [255, 0, 255, 255]
    });
    const [thin, wide] = FEATURES.map(feature => layer.getLabelHalo(feature).outlineWidth);
    expect(wide / thin).toBeCloseTo(3, 5);
  });

  test('a new state changes only the colors and halos, and its removal restores them', () => {
    // The style stays the same object, as in a `BasemapLayer`: its values are kept between updates.
    const style = createStyle();
    const state: Record<string, any> = {};
    const [before, hovered, after] = [null, HOVER_2, {tiles: {place: {}}}].map(states => {
      const layer = update(getLabelLayer(style, states), state);
      const {text, icons} = getDrawnProps(layer);
      return {
        color: layer.getLabelColor(FEATURES[1]),
        iconColor: layer.getIconColor(FEATURES[1]),
        halos: state.halos,
        kept: [state.labelData, state.labelText, text.data, icons.data],
        text: text.updateTriggers,
        icons: icons.updateTriggers
      };
    });
    expect([before, hovered, after].map(({color}) => color)).toEqual([
      [0, 0, 255, 128],
      [255, 0, 0, 255],
      [0, 0, 255, 128]
    ]);
    expect([before, hovered, after].map(({iconColor}) => iconColor)).toEqual([
      [0, 0, 0, 128],
      [0, 255, 0, 255],
      [0, 0, 0, 128]
    ]);
    expect(hovered.halos).not.toEqual(before.halos);
    expect(after.halos).toEqual(before.halos);
    // deck.gl compares most triggers by their entries, and the trigger of the text by identity too.
    const getChanged = (last: any, next: any): string[] =>
      Object.keys(last).filter(name => JSON.stringify(last[name]) !== JSON.stringify(next[name]));
    for (const [last, next] of [
      [before, hovered],
      [hovered, after]
    ]) {
      next.kept.forEach((value, index) => expect(value, String(index)).toBe(last.kept[index]));
      expect(getChanged(last.text, next.text)).toEqual(['getColor']);
      expect(next.text.getText).toBe(last.text.getText);
      expect(getChanged(last.icons, next.icons).sort()).toEqual([
        'getColor',
        'getSdfIcon',
        'getSdfIconHaloColor'
      ]);
    }
  });

  test('a halo that only one state gives keeps the extensions of the text', () => {
    // deck.gl makes the text again, with all its attributes, when a layer gets another extension.
    const style = createStyle({
      paint: {'text-halo-color': '#ffffff', 'text-halo-width': hover(2, 0)}
    });
    const state: Record<string, any> = {};
    const [before, after] = [null, HOVER_2].map(
      states => getDrawnProps(update(getLabelLayer(style, states), state)).text
    );
    // The table has eight values for each label, in the order of `data`. The fifth is the width.
    const getHaloWidth = ({data, labelHalos}: any, feature: unknown): number =>
      labelHalos[8 * data.findIndex((row: any) => row.__source.object === feature) + 4];
    expect(FEATURES.map(feature => getHaloWidth(before, feature))).toEqual([0, 0]);
    expect(getHaloWidth(after, FEATURES[0])).toBe(0);
    expect(getHaloWidth(after, FEATURES[1])).toBeGreaterThan(0);
    expect(after.extensions).toHaveLength(before.extensions.length);
    after.extensions.forEach((extension: any, index: number) =>
      expect(extension.equals(before.extensions[index]), extension.constructor.name).toBe(true)
    );
  });

  test('draws no halos for a state if the halo width of all labels is 0', () => {
    const paint = {
      'text-opacity': hover(1, 0.5),
      'text-halo-color': '#ffffff',
      'text-halo-width': 0
    };
    const {text} = getDrawnProps(update(getLabelLayer(createStyle({paint}), HOVER_2)));
    expect(text.labelHalos).toBeNull();
    expect(text.outlineWidth).toBe(0);
  });

  test('keeps the halos of a state at a zoom where their width is 0', () => {
    const paint = {
      'text-opacity': hover(1, 0.5),
      'text-halo-color': '#ffffff',
      'text-halo-width': ['interpolate', ['linear'], ['zoom'], 9, 0, 10, 2]
    };
    const {text} = getDrawnProps(update(getLabelLayer(createStyle({paint}), HOVER_2)));
    // A width that depends on the zoom only is a uniform. The data does not change with the zoom.
    expect(FEATURES.every((_, index) => text.labelHalos[8 * index + 4] > 0)).toBe(true);
    expect(text.symbolPaint.getUniforms(8.1)).toMatchObject({haloSize: [0, 1], haloOpacity: 0});
    expect(text.symbolPaint.getUniforms(10).haloOpacity).toBe(1);
  });

  test('keeps the triggers with the same states, and without a feature-state in the paint', () => {
    const getTriggers = (style: any, states: BasemapFeatureState | null) => {
      const layer = getLabelLayer(style, states);
      return [layer.getLabelUpdateTriggers(), layer.getIconUpdateTriggers()];
    };
    const style = createStyle();
    expect(getTriggers(style, HOVER_2)).toEqual(getTriggers(style, HOVER_2));
    const other = createStyle({
      paint: {'text-color': ['get', 'color'], 'icon-color': '#000000'}
    });
    expect(getTriggers(other, HOVER_2)).toEqual(getTriggers(other, null));
  });

  test("reads the states under a vector source's promoteId", () => {
    const states = {tiles: {place: {'ref-1': {hover: true}}}};
    const layer = update(getLabelLayer(createStyle({promoteId: {place: 'ref'}}), states));
    expect(layer.getLabelColor(FEATURES[0])).toEqual([255, 0, 0, 255]);
    expect(layer.getLabelColor(FEATURES[1])).toEqual([0, 0, 255, 128]);
  });

  test('is empty without states', () => {
    const layer = update(getLabelLayer(createStyle(), null));
    expect(layer.getLabelColor(FEATURES[1])).toEqual([0, 0, 255, 128]);
    expect(layer.getIconColor(FEATURES[1])).toEqual([0, 0, 0, 128]);
  });
});
