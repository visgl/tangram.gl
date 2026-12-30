// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `text-rotation-alignment` and `text-pitch-alignment`, resolved as MapLibre GL JS resolves `auto`
 * (`SymbolStyleLayer.recalculate`), and the text sublayer props each resolved pair draws with.
 */

import {describe, expect, test} from 'vitest';
import {SymbolAlignmentExtension} from '../src/symbol-alignment-extension';
import {getResolvedAlignment, MVTLabelLayer} from '../src/mvt-label-layer';

describe('getResolvedAlignment', () => {
  test('auto rotation is viewport at points and map along lines, as in MapLibre', () => {
    for (const rotation of [undefined, 'auto']) {
      expect(getResolvedAlignment(rotation, undefined, 'point')).toEqual({
        rotation: 'viewport',
        pitch: 'viewport'
      });
      for (const placement of ['line', 'line-center']) {
        expect(getResolvedAlignment(rotation, undefined, placement)).toEqual({
          rotation: 'map',
          pitch: 'map'
        });
      }
    }
  });

  test('auto pitch follows the resolved rotation', () => {
    for (const placement of ['point', 'line', 'line-center']) {
      expect(getResolvedAlignment('map', 'auto', placement)).toEqual({
        rotation: 'map',
        pitch: 'map'
      });
      expect(getResolvedAlignment('viewport', 'auto', placement)).toEqual({
        rotation: 'viewport',
        pitch: 'viewport'
      });
    }
  });

  test('an explicit value is kept', () => {
    expect(getResolvedAlignment('map', 'viewport', 'point')).toEqual({
      rotation: 'map',
      pitch: 'viewport'
    });
    expect(getResolvedAlignment('viewport', 'map', 'line')).toEqual({
      rotation: 'viewport',
      pitch: 'map'
    });
  });
});

describe('text-rotation-alignment at points', () => {
  function pointText(
    layout: Record<string, unknown>,
    viewport: Record<string, unknown> = {},
    props: Record<string, unknown> = {}
  ): any {
    const layer = new MVTLabelLayer({
      id: 'points',
      config: {labels: true},
      zoom: 14,
      tileZoom: 14,
      tileSize: 512,
      styleLayer: {layout: {'text-field': '{name}', 'text-size': 10, ...layout}},
      ...props
    });
    layer.state = {labelData: [{position: [0.5, 0.5]} as any]};
    layer.context = {viewport: {bearing: 30, ...viewport}} as any;
    layer.internalState = {subLayers: []} as any;
    return layer.renderLayers().at(-1);
  }
  const getAlignmentExtension = (text: any) =>
    text.props.extensions.find((extension: any) => extension instanceof SymbolAlignmentExtension);

  test('viewport and auto keep upright billboards (unchanged)', () => {
    for (const alignment of [undefined, 'auto', 'viewport']) {
      const text = pointText(alignment ? {'text-rotation-alignment': alignment} : {});
      expect(text.props.billboard).toBe(true);
      expect(typeof text.props.getAngle).not.toBe('function');
      expect(getAlignmentExtension(text)).toBeUndefined();
    }
  });

  test('map, with map or auto pitch, draws the text flat in the map plane, east up the line', () => {
    for (const pitch of [undefined, 'auto', 'map']) {
      const text = pointText({
        'text-rotation-alignment': 'map',
        ...(pitch ? {'text-pitch-alignment': pitch} : {})
      });
      expect(text.props.billboard).toBe(false);
      // Drawn along the map's east: deck.gl turns it with the bearing, as MapLibre does.
      expect(typeof text.props.getAngle).not.toBe('function');
      expect(getAlignmentExtension(text)).toBeUndefined();
    }
  });

  test('map adds text-rotate, clockwise, from the map east', () => {
    const text = pointText({'text-rotation-alignment': 'map', 'text-rotate': 90});
    expect(text.props.billboard).toBe(false);
    expect(text.props.getAngle(text.props.data[0])).toBe(-90);
  });

  test('map with viewport pitch: a billboard the shader turns to the map east on screen', () => {
    const text = pointText({'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport'});
    expect(text.props.billboard).toBe(true);
    expect(getAlignmentExtension(text)?.opts).toEqual({rotation: 'map', pitch: 'viewport'});
  });

  test('viewport with map pitch: a billboard the shader lays on the ground', () => {
    const text = pointText({'text-rotation-alignment': 'viewport', 'text-pitch-alignment': 'map'});
    expect(text.props.billboard).toBe(true);
    expect(getAlignmentExtension(text)?.opts).toEqual({rotation: 'viewport', pitch: 'map'});
  });

  test('map on a globe: a billboard the shader turns to the east there, or lays on the globe', () => {
    for (const pitch of ['map', 'viewport']) {
      const text = pointText(
        {'text-rotation-alignment': 'map', 'text-pitch-alignment': pitch},
        {projectionMode: 2}
      );
      expect(text.props.billboard).toBe(true);
      expect(getAlignmentExtension(text)?.opts).toEqual({rotation: 'map', pitch});
    }
  });

  test('a layer drawn flat (billboard: false) stays flat and unturned by the shader', () => {
    const text = pointText(
      {'text-rotation-alignment': 'map', 'text-pitch-alignment': 'viewport'},
      {},
      {billboard: false}
    );
    expect(text.props.billboard).toBe(false);
    expect(getAlignmentExtension(text)).toBeUndefined();
  });
});
