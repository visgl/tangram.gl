// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {log} from '@deck.gl/core';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {getStyleSubLayers} from './geometry-layers';
import {getBasemapLayers} from '../src/index.ts';

// A tile of the source has features of `roads` only, so the `water` style layer matches none of
// them: the basemap logs a diagnostic event for that tile and style layer.
const STYLE: any = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'roads', type: 'line', source: 'tiles', 'source-layer': 'roads'},
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water'}
  ]
};

const TILE = {
  id: '0-0-12',
  index: {x: 0, y: 0, z: 12},
  bbox: {left: 0, top: 0, right: 1, bottom: 1},
  isLoaded: true,
  content: [
    {
      type: 'Feature',
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1]
        ]
      },
      properties: {layerName: 'roads'}
    }
  ]
};

/** Renders the tile's sublayers once, and returns the `log.probe` calls of the basemap. */
function renderTile(): unknown[][] {
  const layer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    zoom: 12,
    styleDefinition: STYLE
  }).find((l: any) => l.id === 'test-tiles');
  layer.context = {viewport: {zoom: 12}};
  layer.state = {
    tileset: {tiles: [TILE]},
    tileLayers: new Map(),
    tilesetViews: new Map([['default', {isTileVisible: () => true}]])
  };
  const probe = vi.spyOn(log, 'probe');
  const sublayers = getStyleSubLayers(layer.renderLayers().flat().filter(Boolean));
  // The roads draw; the water has no sublayer in this tile.
  expect(sublayers.map((sublayer: any) => sublayer.id)).toEqual(['test-tiles-0-0-12-"roads"']);
  return probe.mock.calls.filter(([, message]) => String(message).startsWith('[BasemapLayer]'));
}

describe('basemap runtime log', () => {
  const level = log.getLevel();
  afterEach(() => {
    log.setLevel(level);
    vi.restoreAllMocks();
  });

  test('does not call log.probe in the frame path at log level 0', () => {
    log.setLevel(0);
    // `log.probe` reads `performance.memory` before it compares the level: it must not be called.
    expect(renderTile()).toEqual([]);
  });

  test('logs a style layer without features in a tile at log level 1', () => {
    log.setLevel(1);
    const calls = renderTile();
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe(1);
    expect(calls[0][1]).toBe('[BasemapLayer] Vector tile rendered no matching features');
    expect(calls[0][2]).toEqual({
      sourceId: 'tiles',
      layerId: 'water',
      sourceLayer: 'water',
      tileIndex: {x: 0, y: 0, z: 12}
    });
  });
});
