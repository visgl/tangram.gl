// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {BasemapLayer} from '../src/basemap-layer';

/**
 * A basemap for the tests of detached geometry layers (see `StyledMVTLayer.detachGeometryLayers`).
 * Each tile holds fills, implicit and explicit outlines, lines with zoom paint, a line with a gap,
 * a dashed line, a line style over polygons and lines, and extrusions. The tiles are made by the
 * test: the scene has no network data.
 */

const TILE_URL = /(\d+)\/(\d+)\/(\d+)\.mvt/;

/** A closed ring of a box, in tile coordinates. */
function box(west: number, south: number, east: number, north: number): number[][] {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south]
  ];
}

/** A feature of `layerName`, with the tile and a row number, so that a pick names its source. */
function feature(
  layerName: string,
  tile: string,
  row: number,
  geometry: {type: string; coordinates: unknown}
) {
  return {type: 'Feature', id: row + 1, properties: {layerName, tile, row, height: 20 + 10 * row}, geometry};
}

/** The features of tile `z/x/y`. They vary with the tile, so that tiles draw differently. */
export function getFixtureTileFeatures(z: number, x: number, y: number): unknown[] {
  const tile = `${z}/${x}/${y}`;
  const shift = ((x * 7 + y * 3) % 5) / 40;
  return [
    feature('land', tile, 0, {type: 'Polygon', coordinates: [box(0.02, 0.02, 0.98, 0.98)]}),
    feature('water', tile, 1, {type: 'Polygon', coordinates: [box(0.1 + shift, 0.1, 0.35 + shift, 0.4)]}),
    feature('park', tile, 2, {type: 'Polygon', coordinates: [box(0.55, 0.1 + shift, 0.9, 0.45 + shift)]}),
    feature('road', tile, 3, {type: 'LineString', coordinates: [[0, 0.5 + shift], [1, 0.5 + shift]]}),
    feature('road', tile, 4, {type: 'LineString', coordinates: [[0.5 - shift, 0], [0.5 - shift, 1]]}),
    feature('path', tile, 5, {type: 'LineString', coordinates: [[0.05, 0.95], [0.95, 0.6 + shift]]}),
    feature('mixed', tile, 6, {type: 'Polygon', coordinates: [box(0.15, 0.6, 0.4, 0.85)]}),
    feature('mixed', tile, 7, {type: 'LineString', coordinates: [[0.15, 0.9], [0.45, 0.55]]}),
    feature('building', tile, 8, {type: 'Polygon', coordinates: [box(0.62, 0.62, 0.72, 0.72)]}),
    feature('building', tile, 9, {type: 'Polygon', coordinates: [box(0.78, 0.66 + shift, 0.9, 0.8 + shift)]})
  ];
}

/** The tile `fetch` (the deck.gl prop) of the fixture. */
export async function fetchFixtureTile(url: string): Promise<unknown[]> {
  const [z, x, y] = url.match(TILE_URL)!.slice(1).map(Number);
  return getFixtureTileFeatures(z, x, y);
}

/** The style of the fixture. */
export const FIXTURE_STYLE = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#202020'}},
    {id: 'land', type: 'fill', source: 'tiles', 'source-layer': 'land', paint: {'fill-color': '#d8e8c8', 'fill-antialias': false}},
    // An implicit outline: `MapPathBatches` can share it across tiles on a map.
    {id: 'water', type: 'fill', source: 'tiles', 'source-layer': 'water', paint: {'fill-color': '#4060c0'}},
    // An explicit outline: the fill and its edge stay in one parent with two drawing layers.
    {
      id: 'park',
      type: 'fill',
      source: 'tiles',
      'source-layer': 'park',
      paint: {'fill-color': '#60a040', 'fill-outline-color': '#ff00ff'}
    },
    {
      id: 'road-casing',
      type: 'line',
      source: 'tiles',
      'source-layer': 'road',
      paint: {'line-color': '#803020', 'line-width': 2, 'line-gap-width': 4}
    },
    {
      id: 'road',
      type: 'line',
      source: 'tiles',
      'source-layer': 'road',
      paint: {
        'line-color': '#f0c040',
        'line-width': ['interpolate', ['linear'], ['zoom'], 2, 2, 16, 5]
      }
    },
    {
      id: 'path',
      type: 'line',
      source: 'tiles',
      'source-layer': 'path',
      paint: {'line-color': '#ffffff', 'line-width': 2, 'line-dasharray': [2, 1]}
    },
    // Polygon outlines and line strings: a parent with two drawing layers.
    {id: 'mixed', type: 'line', source: 'tiles', 'source-layer': 'mixed', paint: {'line-color': '#00e0e0', 'line-width': 3}},
    {
      id: 'building',
      type: 'fill-extrusion',
      source: 'tiles',
      'source-layer': 'building',
      paint: {'fill-extrusion-color': '#c08080', 'fill-extrusion-height': ['get', 'height']}
    }
  ]
};

/**
 * A basemap whose vector tile layer gets highlight props. `BasemapLayer` does not forward
 * `autoHighlight` or `highlightedFeatureId`; its vector tile layer passes them to each style layer.
 */
export class HighlightBasemapLayer extends BasemapLayer<{highlight: Record<string, unknown>}> {
  static layerName = 'HighlightBasemapLayer';

  renderLayers(): any {
    return (super.renderLayers() as any[]).flat(Infinity).map(layer =>
      layer?.id === `${this.props.id}-tiles`
        ? layer.clone({highlightColor: [255, 0, 0, 255], ...this.props.highlight})
        : layer
    );
  }
}
