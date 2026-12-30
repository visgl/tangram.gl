// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {getStyleLayerPropsMap, ZoomPaintContext} from '../src/globe-layers.ts';
import {getBasemapLayers} from '../src/index.ts';

const polygon = {
  type: 'Feature',
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 0]
      ]
    ]
  },
  properties: {layerName: 'land'}
};

/** Renders one style layer for one tile and returns the tile's sublayers. */
function renderTile(
  styleLayer: Record<string, unknown>,
  features: unknown[] = [polygon],
  {zoomPaintContext = null, ownProps}: {zoomPaintContext?: ZoomPaintContext | null; ownProps?: object} = {}
): any[] {
  const styleDefinition: any = {
    version: 8,
    sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
    layers: [{source: 'tiles', 'source-layer': 'land', ...styleLayer}]
  };
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition,
    styleLayerProps: getStyleLayerPropsMap(styleDefinition, () => ownProps as any)
  }).find(layer => layer.id === 'test-tiles');
  return vectorLayer.props
    .renderSubLayers({
      id: 'test-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: 12}},
      zoomPaintContext
    })
    .flat();
}

/** The GeoJsonLayer sublayers a layer would create, given data for every geometry kind. */
function drawnKinds(layer: any): string[] {
  return ['polygons-fill', 'polygons-stroke', 'linestrings', 'points-circle'].filter(id =>
    layer.shouldRenderSubLayer(id, [{}])
  );
}

describe('sublayers that draw nothing', () => {
  test('a fill without antialiasing draws polygons only', () => {
    const [layer] = renderTile({
      id: 'land',
      type: 'fill',
      paint: {'fill-color': '#f00', 'fill-antialias': false}
    });
    expect(drawnKinds(layer)).toEqual(['polygons-fill']);
  });

  test('a fill draws polygons, their antialiasing outlines and line strings', () => {
    const [layer] = renderTile({id: 'land', type: 'fill', paint: {'fill-color': '#f00'}});
    expect(drawnKinds(layer)).toEqual(['polygons-fill', 'polygons-stroke', 'linestrings']);
  });

  test('a fill with an outline draws polygons, their outlines and line strings', () => {
    const [layer] = renderTile({
      id: 'land',
      type: 'fill',
      paint: {'fill-color': '#f00', 'fill-outline-color': '#00f'}
    });
    expect(drawnKinds(layer)).toEqual(['polygons-fill', 'polygons-stroke', 'linestrings']);
  });

  test('a line draws polygon outlines and line strings, not polygon fills or points', () => {
    const [layer] = renderTile({id: 'land', type: 'line', paint: {'line-color': '#f00'}});
    expect(drawnKinds(layer)).toEqual(['polygons-stroke', 'linestrings']);
  });

  test('a fill-extrusion draws polygons only', () => {
    const [layer] = renderTile({
      id: 'building',
      type: 'fill-extrusion',
      paint: {'fill-extrusion-height': 10}
    });
    expect(drawnKinds(layer)).toEqual(['polygons-fill']);
  });

  test('a transparent fill with an outline draws the outline only', () => {
    const [layer] = renderTile({
      id: 'land',
      type: 'fill',
      paint: {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#00f'}
    });
    expect(drawnKinds(layer)).toEqual(['polygons-stroke', 'linestrings']);
  });

  test.each([
    ['a transparent fill', {type: 'fill', paint: {'fill-color': 'rgba(255, 0, 0, 0)'}}],
    ['a fill with fill-opacity 0', {type: 'fill', paint: {'fill-opacity': 0}}],
    ['a patterned fill', {type: 'fill', paint: {'fill-pattern': 'dots'}}],
    ['a transparent line', {type: 'line', paint: {'line-opacity': 0}}],
    ['a line of width 0', {type: 'line', paint: {'line-width': 0}}]
  ])('%s creates no sublayer', (_, styleLayer) => {
    expect(renderTile({id: 'land', ...styleLayer})).toEqual([]);
  });

  test('a data-driven transparent color still draws', () => {
    const layers = renderTile({
      id: 'land',
      type: 'fill',
      paint: {'fill-color': ['case', ['has', 'x'], '#f00', 'rgba(0, 0, 0, 0)']}
    });
    expect(layers).toHaveLength(1);
  });

  // MapLibre GL JS does not draw a fill with a constant opacity of 0, whatever its colors are, but
  // `queryRenderedFeatures` finds its features.
  describe('a data-driven color with an opacity of 0', () => {
    const color = ['get', 'color'];
    /** Whether the sublayer draws on the screen, in a mask, and in a pick. */
    const getDraws = (
      paint: Record<string, unknown>,
      props: Record<string, unknown> = {},
      options?: Parameters<typeof renderTile>[2]
    ) => {
      const styleLayer = {id: 'land', type: 'fill', paint: {'fill-color': color, ...paint}};
      const layer = renderTile(styleLayer, undefined, options)[0].clone(props);
      return ['screen', 'mask', 'picking:query'].map(renderPass =>
        layer.filterSubLayer({layer, renderPass, isPicking: renderPass === 'picking:query'})
      );
    };

    test.each([
      ['with an outline', {}],
      ['without an outline', {'fill-antialias': false}],
      ['with a data-driven outline', {'fill-outline-color': color}],
      ['below a zoom', {'fill-opacity': ['step', ['zoom'], 0, 13, 1]}]
    ])('%s does not draw on the screen', (_, paint) => {
      expect(getDraws({'fill-opacity': 0, ...paint})).toEqual([false, true, true]);
    });

    test('draws a highlighted feature', () => {
      expect(getDraws({'fill-opacity': 0}, {highlightedObjectIndex: 0})[0]).toBe(true);
    });

    test('draws with extra props, which can give it another color', () => {
      const ownProps = {getFillColor: [255, 0, 0, 255]};
      expect(getDraws({'fill-opacity': 0}, {}, {ownProps})[0]).toBe(true);
    });

    test('draws where the opacity comes from the data', () => {
      expect(getDraws({'fill-opacity': ['case', ['has', 'x'], 1, 0]})[0]).toBe(true);
    });

    test('draws where the opacity increases before the next style zoom', () => {
      const zoomPaintContext = new ZoomPaintContext();
      const isDrawnFrom = (zoom: number) =>
        getDraws({'fill-opacity': ['interpolate', ['linear'], ['zoom'], zoom, 0, 14, 1]}, {}, {zoomPaintContext})[0];
      expect(isDrawnFrom(12)).toBe(true);
      expect(isDrawnFrom(12.25)).toBe(false);
    });
  });
});
