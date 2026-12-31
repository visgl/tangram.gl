// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `["zoom"]` in the filter of a symbol layer that reads the camera is the zoom of the tile of the symbol,
 * as in MapLibre GL JS: far from a tilted camera, it is lower than the zoom of the view.
 */

import * as maplibregl from 'maplibre-gl';
import {expression, latest} from '@maplibre/maplibre-gl-style-spec';
import {WebMercatorViewport} from '@deck.gl/core';
import {afterEach, expect, test} from 'vitest';
import {renderMapLibreScene} from '../../../../dev/basemap-conformance/src/maplibre';
import {registerBasemapProtocol, unregisterBasemapProtocol} from '../../src/index';
import {toFixtureUrl} from './fixtures';
import {renderBasemapLayer} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const PROTOCOL = 'camera-filter-points';
const SIZE = 9;
const getColor = (index: number) => [60 + 20 * (index % SIZE), 60 + 20 * Math.floor(index / SIZE), 250];

afterEach(() => {
  maplibregl.removeProtocol(PROTOCOL);
  unregisterBasemapProtocol(PROTOCOL);
});

/** MapLibre GL JS without the `transformRequest` of the harness, which stops the URLs of a protocol. */
const maplibre = {
  ...maplibregl,
  Map: class extends maplibregl.Map {
    constructor({transformRequest: _, ...options}: maplibregl.MapOptions) {
      super(options);
    }
  }
};

const varint = (value: number): number[] => (value < 128 ? [value] : [(value & 127) | 128, ...varint(value >>> 7)]);
const field = (tag: number, bytes: number[]) => [(tag << 3) | 2, ...varint(bytes.length), ...bytes];
const text = (value: string) => [...new TextEncoder().encode(value)];

/** The vector tile `z/x/y` of points: the layer `points`, with the color of each point. */
function encodePoints(points: number[][], [z, x, y]: number[]): Uint8Array {
  const features: number[] = [];
  const values: number[] = [];
  points.forEach(([longitude, latitude], index) => {
    const sin = Math.sin((latitude * Math.PI) / 180);
    const world = [longitude / 360 + 0.5, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
    const position = [world[0] * 2 ** z - x, world[1] * 2 ** z - y];
    values.push(...field(4, field(1, text(`rgb(${getColor(index)})`))));
    if (position.every(value => value >= 0 && value < 1)) {
      const geometry = [9, ...position.flatMap(value => varint(2 * Math.floor(value * 4096)))];
      features.push(...field(2, [...field(2, [0, ...varint(index)]), 3 << 3, 1, ...field(4, geometry)]));
    }
  });
  const layer = [...field(1, text('points')), ...features, ...field(3, text('color')), ...values];
  return new Uint8Array(features.length ? field(3, [...layer, 5 << 3, ...varint(4096), 15 << 3, 2]) : []);
}

/** The indices of the points that show. */
function getShown(pixels: ArrayLike<number>): number[] {
  const counts = new Map<string, number>();
  for (let i = 0; i < pixels.length; i += 4) {
    const key = `${pixels[i]},${pixels[i + 1]},${pixels[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Array.from({length: SIZE * SIZE}, (_, index) => index).filter(
    index => (counts.get(String(getColor(index))) ?? 0) > 8
  );
}

test('the zoom of far symbols is lower than that of the view', async () => {
  const scene: ReferenceScene = {id: 'camera-filter-zoom', style: 'ofm-positron', center: [10, 45], zoom: 10};
  const pitch = 75;
  const viewport = new WebMercatorViewport({...VIEWPORT, longitude: 10, latitude: 45, zoom: 10, pitch});
  // Rows on the screen, from the lower edge of the view up to the far part of the map.
  const points = Array.from({length: SIZE * SIZE}, (_, index) =>
    viewport.unproject([56 + 50 * (index % SIZE), VIEWPORT.height - 30 - 45 * Math.floor(index / SIZE)])
  );
  const loadTile = async ({url}: {url: string}) => ({
    data: encodePoints(points, url.slice(`${PROTOCOL}://`.length).split('/').map(Number)).buffer as ArrayBuffer
  });
  maplibregl.addProtocol(PROTOCOL, loadTile);
  registerBasemapProtocol(PROTOCOL, loadTile);
  const createStyle = (filter: unknown): any => ({
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {points: {type: 'vector', tiles: [`${PROTOCOL}://{z}/{x}/{y}`], maxzoom: 14}},
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#000000'}},
      {
        id: 'symbols',
        type: 'symbol',
        source: 'points',
        'source-layer': 'points',
        filter,
        layout: {'icon-image': 'disc', 'icon-allow-overlap': true},
        paint: {'icon-color': ['get', 'color']}
      }
    ]
  });
  /** The rows of points that show in each renderer. */
  const draw = async (filter: unknown) => {
    const style = createStyle(filter);
    const reference = await renderMapLibreScene(
      {maplibregl: maplibre, styleSpec: {expression, latest}},
      structuredClone(style),
      scene,
      {...VIEWPORT, pitch}
    );
    const candidate = await renderBasemapLayer(style, scene, {}, {pitch});
    expect([...reference.problems, ...candidate.problems]).toEqual([]);
    const getRows = (pixels: ArrayLike<number>) => [
      ...new Set(getShown(pixels).map(index => Math.floor(index / SIZE)))
    ];
    return {reference: getRows(reference.pixels), candidate: getRows(candidate.pixels)};
  };
  const all = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  expect(await draw(['>=', ['pitch'], 0])).toEqual({reference: all, candidate: all});
  // The two renderers do not select the same tiles: MapLibre GL JS uses lower zooms nearer to the camera.
  expect(await draw(['any', ['>=', ['zoom'], 10], ['<', ['pitch'], 30]])).toEqual({
    reference: all.slice(0, 6),
    candidate: all.slice(0, 8)
  });
}, 120_000);
