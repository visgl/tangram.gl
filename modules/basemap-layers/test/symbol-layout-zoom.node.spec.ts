// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** Layout properties of symbols are evaluated only at integer zooms, as the specification says. */

import {WebMercatorViewport} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';

const SPRITE_ATLASES = [
  {
    id: 'default',
    image: 'https://example.com/sprite.png',
    mapping: getSpriteIconMapping({
      square: {x: 0, y: 0, width: 20, height: 20},
      bar: {x: 20, y: 0, width: 40, height: 20}
    })
  }
];
const FEATURES = [
  {
    type: 'Feature',
    properties: {name: 'First label', rank: 1},
    geometry: {type: 'Point', coordinates: [0.4, 0.4]}
  },
  {
    type: 'Feature',
    properties: {name: 'Second label', rank: 2},
    // To the left, so that upright symbols are turned around, and with bends.
    geometry: {
      type: 'LineString',
      coordinates: [0.9, 0.7, 0.5, 0.3, 0.1].map((x, i) => [x, i % 2 ? 0.55 : 0.5])
    }
  }
];

type StyleValues = Record<string, unknown>;

const getStyleLayer = (layout: StyleValues, paint: StyleValues = {}) => ({
  layout: {'text-field': '{name}', 'icon-image': 'square', ...layout},
  paint
});

/** A label layer at `zoom`, updated as deck.gl updates it. `state` is that of its last update. */
function updateLayer(
  styleLayer: ReturnType<typeof getStyleLayer>,
  zoom: number,
  state: Record<string, any> = {}
): any {
  const layer: any = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    data: FEATURES,
    zoom,
    spriteAtlases: SPRITE_ATLASES,
    styleLayer
  } as any);
  layer.context = {
    viewport: new WebMercatorViewport({width: 512, height: 512, longitude: 0, latitude: 0, zoom})
  };
  layer.state = state;
  layer.setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {dataChanged: !state.labelData}, oldProps: {}} as any);
  return layer;
}

const PROPS = ['billboard', 'lineHeight', 'fontFamily', 'fontWeight'];

/** All that a layer draws and places, as text. */
function describeLayer(layer: any): string {
  const {rules, order, textBoxes, iconBoxes, textPadding} = layer.getPlacementGeometry() ?? {};
  const sublayers = layer.renderLayers().map(({id, props}: any) => {
    const {data} = props;
    const accessors = Object.keys(props).filter(
      name => /^get[A-Z]/.test(name) && typeof props[name] === 'function'
    );
    return [
      id,
      PROPS.map(name => props[name]),
      accessors.map(name => [
        name,
        data.map((row: any, index: number) => props[name](row, {index, data, target: []}))
      ])
    ];
  });
  const boxes = [textBoxes, iconBoxes].map(values => values && [...values]);
  return JSON.stringify([rules, order, boxes, textPadding, sublayers]);
}

/** Two values of each layout property, that give other symbols. The size has tests of its own. */
const VALUES: [name: string, lower: unknown, upper: unknown, layout?: StyleValues][] = [
  ['icon-allow-overlap', false, true],
  ['icon-anchor', 'center', 'top'],
  ['icon-ignore-placement', false, true],
  ['icon-image', 'square', 'bar'],
  ['icon-keep-upright', false, true, {'symbol-placement': 'line'}],
  ['icon-offset', [0, 0], [4, 0]],
  ['icon-optional', false, true],
  ['icon-overlap', 'never', 'always'],
  ['icon-padding', [2], [4]],
  ['icon-rotate', 0, 30],
  ['icon-rotation-alignment', 'viewport', 'map'],
  ['icon-text-fit', 'none', 'both'],
  ['icon-text-fit-padding', [0, 0, 0, 0], [2, 2, 2, 2], {'icon-text-fit': 'both'}],
  ['symbol-placement', 'point', 'line'],
  ['symbol-sort-key', ['get', 'rank'], ['-', ['get', 'rank']]],
  ['symbol-spacing', 250, 20, {'symbol-placement': 'line'}],
  ['text-allow-overlap', false, true],
  ['text-anchor', 'center', 'top-left'],
  ['text-field', 'one', 'other'],
  ['text-font', ['Noto Sans Regular'], ['Noto Sans Bold']],
  ['text-ignore-placement', false, true],
  ['text-justify', 'left', 'right', {'text-max-width': 4}],
  ['text-keep-upright', true, false, {'symbol-placement': 'line'}],
  ['text-letter-spacing', 0, 0.5],
  ['text-line-height', 1.2, 2],
  ['text-max-angle', 45, 1, {'symbol-placement': 'line'}],
  ['text-max-width', 10, 4],
  ['text-offset', [0, 0], [0, 1]],
  ['text-optional', false, true],
  ['text-overlap', 'never', 'always'],
  ['text-padding', 2, 4],
  ['text-pitch-alignment', 'viewport', 'map', {'text-rotation-alignment': 'map'}],
  ['text-radial-offset', 0, 1, {'text-variable-anchor': ['top']}],
  ['text-rotate', 0, 30],
  ['text-rotation-alignment', 'viewport', 'map'],
  ['text-transform', 'none', 'uppercase'],
  ['text-variable-anchor', ['top'], ['bottom']],
  ['text-variable-anchor-offset', ['top', [0, 0]], ['top', [1, 1]]]
];

/** A layout property that changes at zoom 4.5. */
const getStep = ([name, lower, upper]: (typeof VALUES)[number]): StyleValues => {
  const [before, after] = [lower, upper].map(value =>
    Array.isArray(value) && name !== 'symbol-sort-key' ? ['literal', value] : value
  );
  return {[name]: ['step', ['zoom'], before, 4.5, after]};
};

describe('a layout property with a zoom expression', () => {
  test.each(VALUES)('%s has the value at the integer zoom', (...values) => {
    const styleLayer = getStyleLayer({...values[3], ...getStep(values)});
    const atInteger = describeLayer(updateLayer(styleLayer, 4));
    expect(describeLayer(updateLayer(styleLayer, 4.8))).toBe(atInteger);
    expect(describeLayer(updateLayer(styleLayer, 5))).not.toBe(atInteger);
  });

  test('changes the update triggers and the kept boxes only at an integer zoom', () => {
    const styleLayer = getStyleLayer(Object.assign({}, ...VALUES.map(getStep)));
    const state: Record<string, any> = {};
    const update = (zoom: number) => {
      const layer = updateLayer(styleLayer, zoom, state);
      return {
        text: layer.getLabelUpdateTriggers(),
        icon: layer.getIconUpdateTriggers(),
        rows: state.labelData,
        geometry: layer.getPlacementGeometry()
      };
    };
    const first = update(4);
    const next = update(4.75);
    expect(next.text).toEqual(first.text);
    expect(next.icon).toEqual(first.icon);
    expect(next.rows).toBe(first.rows);
    expect(next.geometry).toBe(first.geometry);
    const last = update(5);
    expect(last.text.getText).not.toBe(first.text.getText);
    expect(last.text.getPixelOffset).not.toBe(first.text.getPixelOffset);
    expect(last.icon.getIcon).not.toBe(first.icon.getIcon);
    expect(last.icon.getPixelOffset).not.toBe(first.icon.getPixelOffset);
    expect(last.geometry).not.toBe(first.geometry);
  });
});

test('paint properties of a feature change at each zoom step', () => {
  const styleLayer = getStyleLayer(
    {},
    {'text-color': ['step', ['zoom'], '#000000', 4.5, ['rgb', ['*', 255, ['get', 'rank']], 0, 0]]}
  );
  const read = (zoom: number) => {
    const layer = updateLayer(styleLayer, zoom);
    return [layer.getLabelColor(FEATURES[0]), layer.getLabelUpdateTriggers().getColor];
  };
  expect(read(4.4)[0]).toEqual([0, 0, 0, 255]);
  expect(read(4.6)[0]).toEqual([255, 0, 0, 255]);
  expect(read(4.6)[1]).not.toBe(read(4.4)[1]);
});

test('a view below zoom 0 has the layout of zoom 0, the zoom of its tiles', () => {
  const styleLayer = getStyleLayer({
    'text-field': ['step', ['zoom'], 'below', 0, 'at zoom 0'],
    'text-size': ['interpolate', ['linear'], ['zoom'], 0, 10, 1, 20]
  });
  const layer = updateLayer(styleLayer, -0.5);
  expect(layer.getLabel(FEATURES[0])).toBe('at zoom 0');
  expect(layer.getLabelSize(FEATURES[0])).toBe(20);
});
