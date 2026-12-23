// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, MapView} from '@deck.gl/core';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {afterEach, describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {setFillWorkerEnabled} from '../src/fill-worker';
import {FixtureDeck} from './fixture-deck';

// A basemap loads the tiles of a fixed map view from the view center outward: the tile under the
// view center is requested first, loads first and is the first tile drawn.

let deck: Deck<any> | null = null;
let parent: HTMLDivElement | null = null;

afterEach(() => {
  setFillWorkerEnabled(true);
  deck?.finalize();
  deck = null;
  parent?.remove();
  parent = null;
});

/** Each tile holds one square, in tile-local coordinates. */
const square = [
  {
    type: 'Feature',
    properties: {layerName: 'area'},
    geometry: {
      type: 'Polygon',
      coordinates: [
        [
          [0.1, 0.1],
          [0.9, 0.1],
          [0.9, 0.9],
          [0.1, 0.9],
          [0.1, 0.1]
        ]
      ]
    }
  }
];

const style = {
  version: 8,
  sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
  layers: [
    {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
    {id: 'area', type: 'fill', source: 'tiles', 'source-layer': 'area', paint: {'fill-color': '#ff0000'}}
  ]
} as any;

/** The z/x/y of a tile header or index. */
const getKey = ({x, y, z}: {x: number; y: number; z: number}) => `${z}/${x}/${y}`;

/** The z/x/y of the tile at a zoom that holds a longitude and latitude. */
function getTileAt(longitude: number, latitude: number, z: number): string {
  const scale = 2 ** z;
  const mercatorY = Math.asinh(Math.tan((latitude * Math.PI) / 180));
  const x = Math.floor(((longitude + 180) / 360) * scale);
  const y = Math.floor(((1 - mercatorY / Math.PI) / 2) * scale);
  return `${z}/${x}/${y}`;
}

describe('center-first tile loads', () => {
  test('the tile at the view center of a map view is requested, loaded and drawn first', async () => {
    // The squares are drawn on the main thread: a fill worker could end the tiles in another order.
    setFillWorkerEnabled(false);
    const requested: string[] = [];
    const loaded: string[] = [];
    let firstDrawn: string[] | null = null;
    // The view center is near the top left corner of tile 4/9/8, so the view also shows the
    // tiles above it and to its left: the tile traversal, by rows from the top left, gives the
    // center tile last.
    const viewState = {longitude: 23.625, latitude: -1.125, zoom: 4.6};
    parent = document.createElement('div');
    document.body.append(parent);
    deck = new FixtureDeck({
      parent,
      width: 512,
      height: 512,
      useDevicePixels: false,
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      views: new MapView({id: 'map'}),
      viewState,
      layers: [
        new BasemapLayer({
          id: 'basemap',
          mode: 'map',
          style,
          fetch: async (url: string) => {
            requested.push(url.match(/(\d+\/\d+\/\d+)\.mvt/)![1]);
            return square;
          },
          onTileLoad: tile => loaded.push(getKey(tile.index))
        })
      ],
      onAfterRender: () => {
        // The tiles of the sublayers drawn: each sublayer of a tile has the tile in its props, or
        // a parent that has it.
        const drawn = new Set<string>();
        for (const layer of (deck as any)?.layerManager?.getLayers() ?? []) {
          let tileLayer = layer;
          while (tileLayer && !tileLayer.props.tile) {
            tileLayer = tileLayer.parent;
          }
          if (tileLayer && !layer.isComposite) {
            drawn.add(getKey(tileLayer.props.tile.index));
          }
        }
        if (!firstDrawn && drawn.size > 0) {
          firstDrawn = [...drawn];
        }
      },
      onError: error => {
        throw error;
      }
    });
    await vi.waitFor(
      () => {
        expect(requested.length).toBeGreaterThan(1);
        expect(loaded).toHaveLength(requested.length);
      },
      {timeout: 30_000}
    );
    await vi.waitFor(() => expect(firstDrawn).not.toBeNull(), {timeout: 30_000});
    const z = Number(requested[0].split('/')[0]);
    const center = getTileAt(viewState.longitude, viewState.latitude, z);
    // The traversal order, by rows from the top left, would not give the center tile first.
    expect([...requested].sort((a, b) => {
      const [, ax, ay] = a.split('/').map(Number);
      const [, bx, by] = b.split('/').map(Number);
      return ay - by || ax - bx;
    })[0]).not.toBe(center);
    expect(requested[0]).toBe(center);
    expect(loaded[0]).toBe(center);
    expect(firstDrawn).toContain(center);
  });

  test('the center tile draws first and alone when its response ends after the others', async () => {
    setFillWorkerEnabled(false);
    const ended: string[] = [];
    const loaded: string[] = [];
    let firstDrawn: string[] | null = null;
    const viewState = {longitude: 23.625, latitude: -1.125, zoom: 4.6};
    const getCenter = (key: string) => getTileAt(viewState.longitude, viewState.latitude, Number(key.split('/')[0]));
    parent = document.createElement('div');
    document.body.append(parent);
    // The tile results are handed over on animation frames. This deck must draw on the same frames,
    // as an app does: with the timer of `FixtureDeck`, the other tiles can come before a draw.
    deck = new Deck({
      parent,
      width: 512,
      height: 512,
      useDevicePixels: false,
      deviceProps: {type: 'webgl', adapters: [webgl2Adapter]},
      views: new MapView({id: 'map'}),
      viewState,
      layers: [
        new BasemapLayer({
          id: 'basemap',
          mode: 'map',
          style,
          fetch: async (url: string) => {
            const key = url.match(/(\d+\/\d+\/\d+)\.mvt/)![1];
            // The center tile is the largest response: it ends 150 ms after the others.
            await new Promise(resolve => setTimeout(resolve, key === getCenter(key) ? 150 : 0));
            ended.push(key);
            return square;
          },
          onTileLoad: tile => loaded.push(getKey(tile.index))
        })
      ],
      onAfterRender: () => {
        const drawn = new Set<string>();
        for (const layer of (deck as any)?.layerManager?.getLayers() ?? []) {
          let tileLayer = layer;
          while (tileLayer && !tileLayer.props.tile) {
            tileLayer = tileLayer.parent;
          }
          if (tileLayer && !layer.isComposite) {
            drawn.add(getKey(tileLayer.props.tile.index));
          }
        }
        if (!firstDrawn && drawn.size > 0) {
          firstDrawn = [...drawn];
        }
      },
      onError: error => {
        throw error;
      }
    });
    await vi.waitFor(
      () => {
        expect(ended.length).toBeGreaterThan(1);
        expect(loaded).toHaveLength(ended.length);
      },
      {timeout: 30_000}
    );
    await vi.waitFor(() => expect(firstDrawn).not.toBeNull(), {timeout: 30_000});
    const center = getCenter(ended[0]);
    expect(ended.at(-1)).toBe(center);
    expect(loaded[0]).toBe(center);
    expect(firstDrawn).toEqual([center]);
  });
});
