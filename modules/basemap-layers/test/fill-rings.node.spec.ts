// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A fill triangulates a polygon with at most `MAX_FILL_RINGS` rings, as MapLibre GL JS does: the
// outer ring and the largest holes. earcut slows down with the count of holes, and a tile can
// hold a polygon with thousands of them.
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {describe, expect, test} from 'vitest';
import {getFillRings, MAX_FILL_RINGS} from '../src/fill-rings';
import {getBasemapLayers} from '../src/index.ts';

/** A closed square ring with its lower-left corner at (x, y), in thousandths of the tile. */
function square(x: number, y: number, size: number): number[][] {
  const s = (value: number) => value / 1000;
  return [
    [s(x), s(y)],
    [s(x + size), s(y)],
    [s(x + size), s(y + size)],
    [s(x), s(y + size)],
    [s(x), s(y)]
  ];
}

/** An outer ring the size of the tile, with `count` square holes, hole `i` of side `1 + (i % 7)`. */
function polygonWithHoles(count: number): number[][][] {
  const holes: number[][][] = [];
  for (let i = 0; i < count; i++) {
    holes.push(square(10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20, 1 + (i % 7)));
  }
  return [square(0, 0, 1000), ...holes];
}

describe('getFillRings', () => {
  test('MapLibre limits a fill to 500 rings', () => {
    expect(MAX_FILL_RINGS).toBe(500);
  });

  test('returns a polygon with few enough rings as it is', () => {
    const rings = polygonWithHoles(MAX_FILL_RINGS - 1);
    expect(getFillRings(rings)).toBe(rings);
  });

  test('keeps the outer ring and the largest holes, in their order', () => {
    const rings = polygonWithHoles(600);
    const result = getFillRings(rings);
    expect(result).toHaveLength(MAX_FILL_RINGS);
    expect(result[0]).toBe(rings[0]);
    const side = (ring: number[][]) => Math.round((ring[1][0] - ring[0][0]) * 1000);
    const kept = result.slice(1);
    const dropped = rings.slice(1).filter(ring => !kept.includes(ring));
    expect(Math.min(...kept.map(side))).toBeGreaterThanOrEqual(Math.max(...dropped.map(side)));
    const order = kept.map(ring => rings.indexOf(ring));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test('returns the same result for the same rings', () => {
    const rings = polygonWithHoles(600);
    expect(getFillRings(rings)).toBe(getFillRings(rings));
  });
});

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

const FILL = {id: 'wood', type: 'fill', paint: {'fill-color': '#0f0'}};
const LINE = {id: 'wood', type: 'line', paint: {'line-color': '#0f0'}};

/** The geometry layer of a style layer for the features of one tile. */
function createGeometryLayer(features: unknown[], styleLayer: Record<string, unknown>): any {
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{...styleLayer, source: 'tiles', 'source-layer': 'wood'}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  return [
    vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: features,
      tile: {index: {x: 0, y: 0, z: 12}}
    })
  ].flat(3)[0];
}

/**
 * Initializes a style layer's geometry layer for `features`, and edits it for each more style layer.
 * Returns the sublayers of the last one by kind.
 */
function initializeFill(
  features: unknown[],
  ...styleLayers: Record<string, unknown>[]
): Record<string, any> {
  const layers = (styleLayers.length ? styleLayers : [FILL]).map(styleLayer =>
    createGeometryLayer(features, styleLayer)
  );
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  let sublayers: Record<string, any> = {};
  try {
    testLayer({
      Layer: layers[0].constructor,
      device,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: layers.map(layer => ({
        title: `draws a ${layer.id}`,
        props: {
          ...layer.props,
          extensions: layer.props.extensions ?? [],
          data: features,
          coordinateOrigin: [0, 0, 0],
          coordinateSystem: 'default',
          opacity: 1,
          visible: true
        },
        onAfterUpdate: ({subLayers}: {subLayers: any[]}) => {
          sublayers = {};
          for (const sublayer of subLayers) {
            const id = ['polygons-fill', 'polygons-stroke'].find(kind =>
              sublayer.id.includes(`-${kind}`)
            );
            sublayers[id ?? sublayer.id] = sublayer;
          }
        }
      }))
    });
  } finally {
    device.destroy();
  }
  return sublayers;
}

describe('a fill of a polygon with many holes', () => {
  const rings = polygonWithHoles(600);
  const feature = {
    type: 'Feature',
    geometry: {type: 'Polygon', coordinates: rings},
    properties: {layerName: 'wood'}
  };

  test('triangulates the outer ring and the largest holes only', () => {
    const fill = initializeFill([feature])['polygons-fill'];
    const limited = initializeFill([
      {...feature, geometry: {type: 'Polygon', coordinates: getFillRings(rings).slice()}}
    ])['polygons-fill'];
    expect(fill.state.polygonTesselator.vertexCount).toBe(
      limited.state.polygonTesselator.vertexCount
    );
  });

  test('outlines the kept rings only, as MapLibre GL JS does', () => {
    const outline = initializeFill([feature])['polygons-stroke'];
    const kept = new Set(getFillRings(rings));
    expect(outline.props.data).toHaveLength(MAX_FILL_RINGS);
    for (const row of outline.props.data) {
      expect(kept.has(row.geometry.coordinates)).toBe(true);
    }
  });

  test('outlines the kept rings only, also where no fill draws', () => {
    // A patterned fill whose images are in two sprites draws its outlines in sublayers of their own.
    const sublayers = initializeFill([feature], {
      ...FILL,
      paint: {'fill-color': 'rgba(0, 0, 0, 0)', 'fill-outline-color': '#0f0'}
    });
    expect(sublayers['polygons-fill']).toBeUndefined();
    expect(sublayers['polygons-stroke'].props.data).toHaveLength(MAX_FILL_RINGS);
  });

  test('keeps all rings of the feature, and of a line layer', () => {
    const outline = initializeFill([feature], LINE)['polygons-stroke'];
    expect(feature.geometry.coordinates).toBe(rings);
    expect(feature.geometry.coordinates).toHaveLength(601);
    expect(outline.props.data).toHaveLength(601);
  });

  test('outlines the rings of the new type after a style edit', () => {
    const features = [feature];
    expect(initializeFill(features, FILL, LINE)['polygons-stroke'].props.data).toHaveLength(601);
    expect(initializeFill(features, LINE, FILL)['polygons-stroke'].props.data).toHaveLength(
      MAX_FILL_RINGS
    );
  });
});
