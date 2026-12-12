// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {describe, expect, test} from 'vitest';
import {WebMercatorViewport} from '@deck.gl/core';
import {SymbolTranslateExtension} from '../src/fill-style-extensions.ts';
import type {PlacementSymbol} from '../src/label-placement.ts';
import {MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {getSpriteIconMapping} from '../src/sprite.ts';

const ATLAS = {
  id: 'default',
  image: 'https://example.com/sprite.png',
  mapping: getSpriteIconMapping({dot: {x: 0, y: 0, width: 8, height: 8}})
};

const VIEWPORT = {width: 400, height: 200};

/** A map view of the size of `VIEWPORT` at zoom 8, turned and tilted. */
function mapViewport(bearing: number, pitch = 0): any {
  return new WebMercatorViewport({...VIEWPORT, longitude: 0, latitude: 0, zoom: 8, bearing, pitch});
}

/** A label layer with one symbol, text and icon, at longitude and latitude 0, at `zoom`. */
function symbolLayer(paint: Record<string, unknown>, zoom = 8, viewport = mapViewport(0)): any {
  const layer: any = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    styleLayer: {
      layout: {'text-field': 'abcd', 'text-size': 10, 'icon-image': 'dot'},
      paint
    },
    zoom,
    spriteAtlases: [ATLAS],
    tiles: []
  } as any);
  const properties = {};
  layer.state = {
    labelData: [
      {
        position: [0, 0],
        __source: {object: {geometry: {type: 'Point', coordinates: [0, 0]}, properties}, index: 0}
      }
    ]
  };
  layer.context = {viewport, device: {type: 'webgl'}} as any;
  layer.internalState = {subLayers: []} as any;
  return layer;
}

/** The centres of the symbol's text and icon boxes for collision, in `viewport`. */
function placedCentres(layer: any, viewport: any) {
  layer.context.viewport = viewport;
  const out: PlacementSymbol[] = [];
  layer.getPlacementSymbols(viewport, 0, out);
  const centre = ([x1, y1, x2, y2]: number[]) => [(x1 + x2) / 2, (y1 + y2) / 2];
  return {text: centre(out[0].text!.box!), icon: centre(out[0].icon!.box!)};
}

/**
 * Where MapLibre GL JS moves a symbol: by `[x, y]` pixels at the view's zoom on the ground plane,
 * from the anchor at longitude and latitude 0, in screen pixels.
 */
function groundShift(viewport: any, [x, y]: number[]): number[] {
  const anchor = viewport.projectPosition([0, 0, 0]);
  const moved = [anchor[0] + x / viewport.scale, anchor[1] - y / viewport.scale, 0];
  const [ax, ay] = viewport.project(viewport.unprojectPosition(anchor));
  const [mx, my] = viewport.project(viewport.unprojectPosition(moved));
  return [mx - ax, my - ay];
}

describe('text-translate and icon-translate', () => {
  test('are not applied when the layer does not set them: the default is [0, 0]', () => {
    const layer = symbolLayer({});
    expect(layer.getSymbolTranslate('text')).toBeNull();
    expect(layer.getSymbolTranslate('icon')).toBeNull();
    for (const sublayer of layer.renderLayers()) {
      expect(sublayer.props.extensions).not.toContainEqual(expect.any(SymbolTranslateExtension));
    }
  });

  test('resolve the offset and its anchor, map by default, for text and icon apart', () => {
    const layer = symbolLayer({
      'text-translate': [20, 10],
      'icon-translate': [-4, 6],
      'icon-translate-anchor': 'viewport'
    });
    expect(layer.getSymbolTranslate('text')).toEqual({
      fillTranslate: [20, 10],
      fillTranslateAnchor: 'map'
    });
    expect(layer.getSymbolTranslate('icon')).toEqual({
      fillTranslate: [-4, 6],
      fillTranslateAnchor: 'viewport'
    });
  });

  test('evaluate zoom expressions at the stepped zoom', () => {
    const paint = {
      'text-translate': ['interpolate', ['linear'], ['zoom'], 4, ['literal', [0, 0]], 12, ['literal', [16, 8]]],
      'icon-translate': {stops: [[4, [0, 0]], [12, [8, -8]]]},
      'icon-translate-anchor': ['step', ['zoom'], 'map', 6, 'viewport']
    };
    const layer = symbolLayer(paint, 8);
    expect(layer.getSymbolTranslate('text').fillTranslate).toEqual([8, 4]);
    expect(layer.getSymbolTranslate('icon')).toEqual({
      fillTranslate: [4, -4],
      fillTranslateAnchor: 'viewport'
    });
    expect(symbolLayer(paint, 5).getSymbolTranslate('icon').fillTranslateAnchor).toBe('map');
  });

  test('pass the offsets to the text and icon sublayers with the translate extension', () => {
    const layer = symbolLayer({
      'text-translate': [20, 10],
      'text-translate-anchor': 'viewport',
      'icon-translate': [-4, 6]
    });
    const [icons, text] = layer.renderLayers();
    expect(icons.id).toContain('icons');
    expect(icons.props.extensions).toContainEqual(expect.any(SymbolTranslateExtension));
    expect(icons.props.fillTranslate).toEqual([-4, 6]);
    expect(icons.props.fillTranslateAnchor).toBe('map');
    expect(text.props.extensions).toContainEqual(expect.any(SymbolTranslateExtension));
    expect(text.props.fillTranslate).toEqual([20, 10]);
    expect(text.props.fillTranslateAnchor).toBe('viewport');
  });

  test('moves collision boxes and installs the translate extension on WebGPU', () => {
    const paint = {'text-translate': [20, 10], 'icon-translate': [9, -4]};
    const viewport = mapViewport(45, 45);
    const layer = symbolLayer(paint, 8, viewport);
    layer.context.device = {type: 'webgpu'};
    for (const sublayer of layer.renderLayers()) {
      expect(sublayer.props.extensions).toContainEqual(expect.any(SymbolTranslateExtension));
    }
    const moved = placedCentres(layer, viewport);
    expect(moved).toEqual(placedCentres(symbolLayer(paint, 8, viewport), viewport));
    expect(moved.text).not.toEqual(placedCentres(symbolLayer({}, 8, viewport), viewport).text);
    expect(moved.icon).not.toEqual(placedCentres(symbolLayer({}, 8, viewport), viewport).icon);
  });

  describe.each([0, 45])('collide where they are drawn, at pitch %i', pitch => {
    const viewport = mapViewport(45, pitch);
    const base = placedCentres(symbolLayer({}, 8, viewport), viewport);

    test.each(['map', 'viewport'] as const)('anchor %s', anchor => {
      const layer = symbolLayer(
        {
          'text-translate': [20, 10],
          'text-translate-anchor': anchor,
          'icon-translate': [-6, 12],
          'icon-translate-anchor': anchor
        },
        8,
        viewport
      );
      const placed = placedCentres(layer, viewport);
      // A viewport offset is turned by the bearing on the ground, so it keeps its screen direction.
      const turn = (offset: number[]) => {
        if (anchor === 'map') return offset;
        const angle = (45 * Math.PI) / 180;
        const [x, y] = offset;
        return [x * Math.cos(angle) - y * Math.sin(angle), x * Math.sin(angle) + y * Math.cos(angle)];
      };
      const textShift = groundShift(viewport, turn([20, 10]));
      const iconShift = groundShift(viewport, turn([-6, 12]));
      expect(placed.text[0] - base.text[0]).toBeCloseTo(textShift[0], 3);
      expect(placed.text[1] - base.text[1]).toBeCloseTo(textShift[1], 3);
      expect(placed.icon[0] - base.icon[0]).toBeCloseTo(iconShift[0], 3);
      expect(placed.icon[1] - base.icon[1]).toBeCloseTo(iconShift[1], 3);
      if (pitch === 0) {
        // Flat: a viewport offset is the offset on screen; a map offset turns with the map.
        if (anchor === 'viewport') {
          expect(textShift[0]).toBeCloseTo(20, 3);
          expect(textShift[1]).toBeCloseTo(10, 3);
        } else {
          expect(Math.hypot(textShift[0], textShift[1])).toBeCloseTo(Math.hypot(20, 10), 3);
          expect(Math.hypot(textShift[0] - 20, textShift[1] - 10)).toBeGreaterThan(10);
        }
      }
    });
  });
});
