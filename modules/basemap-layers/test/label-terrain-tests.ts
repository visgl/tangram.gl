// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, _GlobeView as GlobeView} from '@deck.gl/core';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, createBackendRenderer} from './backend-paint-tests';

const ZOOM = 9.5;
const DEM_ZOOM = 10;

/** The meters and the degrees of a pixel, near the equator. */
const METERS_PER_PIXEL = 40075016.7 / 512 / 2 ** ZOOM;
const DEGREES_PER_PIXEL = 360 / 512 / 2 ** ZOOM;

/** The longitude and the latitude of the middle of the view, which is the middle of a DEM tile. */
const CENTER = 180 / 2 ** DEM_ZOOM;

/** The height of the high half of the ground, in pixels. */
const HEIGHT = 40;

/** The pixels of a DEM tile. The mesh of a tile has a cell for each of them: a software GPU is slow with more. */
const DEM_SIZE = 64;

/**
 * A DEM tile whose north or south half is high. All tiles of the DEM have this image. An elevation of
 * terrarium is `red * 256 + green + blue / 256 - 32768`.
 */
function createDemUrl(highHalf: 'north' | 'south'): string {
  const canvas = document.createElement('canvas');
  canvas.width = DEM_SIZE;
  canvas.height = DEM_SIZE;
  const context = canvas.getContext('2d')!;
  const drawHalf = (y: number, elevation: number) => {
    const value = Math.round(elevation) + 32768;
    context.fillStyle = `rgb(${value >> 8}, ${value & 255}, 0)`;
    context.fillRect(0, y, DEM_SIZE, DEM_SIZE / 2);
  };
  drawHalf(0, highHalf === 'north' ? HEIGHT * METERS_PER_PIXEL : 0);
  drawHalf(DEM_SIZE / 2, highHalf === 'south' ? HEIGHT * METERS_PER_PIXEL : 0);
  return canvas.toDataURL();
}

/** Registers the tests of the placement of labels on a terrain for one GPU backend. */
export function defineLabelTerrainTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);
  const viewState = {longitude: CENTER, latitude: CENTER, zoom: ZOOM, pitch: 60, bearing: 0};

  /**
   * Draws a red label in the north and a blue one in the south, and gives the middle row of each one that shows.
   * `places` has the pixels of each one from the middle, to the north.
   */
  const drawLabels = async (
    view: MapView | GlobeView,
    highHalf: 'north' | 'south',
    places: [number, number],
    hiddenHalf?: 'south'
  ) => {
    const createFeature = (color: string, north: number) => ({
      type: 'Feature',
      properties: {color},
      geometry: {type: 'Point', coordinates: [CENTER, CENTER + north * DEGREES_PER_PIXEL]}
    });
    const features = [createFeature('#ff0000', places[0]), createFeature('#0000ff', places[1])];
    const createStyle = (half: 'north' | 'south') => ({
      version: 8,
      sources: {
        dem: {
          type: 'raster-dem',
          tiles: [createDemUrl(half)],
          encoding: 'terrarium',
          tileSize: 256,
          minzoom: DEM_ZOOM,
          maxzoom: DEM_ZOOM
        },
        places: {type: 'geojson', data: {type: 'FeatureCollection', features}}
      },
      terrain: {source: 'dem'},
      layers: [
        {
          id: 'places',
          type: 'symbol',
          source: 'places',
          layout: {'text-field': 'HHH', 'text-size': 20},
          paint: {'text-color': ['get', 'color']}
        }
      ]
    });
    const createBasemap = (half: 'north' | 'south', visible: boolean) =>
      new BasemapLayer({id: `label-terrain-${half}-${visible}`, visible, style: createStyle(half)} as any);
    const layers = [createBasemap(highHalf, true), ...(hiddenHalf ? [createBasemap(hiddenHalf, false)] : [])];
    const {data, width} = await render(layers, {view, viewState});
    const rows: {north: number[]; south: number[]} = {north: [], south: []};
    for (let i = 0; i < data.length; i += 4) {
      const redness = data[i] - data[i + 2];
      if (Math.abs(redness) > 100) {
        rows[redness > 0 ? 'north' : 'south'].push(Math.floor(i / 4 / width));
      }
    }
    const getMiddle = (values: number[]) =>
      values.length ? (Math.min(...values) + Math.max(...values)) / 2 : null;
    return {north: getMiddle(rows.north), south: getMiddle(rows.south)};
  };

  const mapView = new MapView({id: 'label-terrain-map'});

  describe.each([
    ['map', mapView],
    ['globe', new GlobeView({id: 'label-terrain-globe'})]
  ])(`${deviceType}: labels on a terrain on a %s`, (_mode, view) => {
    test('do not collide where the ground moves them apart', async () => {
      const {north, south} = await drawLabels(view, 'north', [10, -10]);
      expect(north).not.toBeNull();
      expect(south).not.toBeNull();
      // At sea level, they are 10 pixels apart on the screen.
      expect(Math.abs(north! - south!)).toBeGreaterThan(30);
    });

    test('collide where the ground moves them to one place', async () => {
      // At sea level, they are 48 pixels apart on the screen. The ground raises the one in the south. The one in
      // the north is so far behind the high half that this half does not hide it.
      const {north, south} = await drawLabels(view, 'south', [140, -10]);
      expect([north, south].filter(row => row === null)).toHaveLength(1);
    });
  });

  test(`${deviceType}: labels are not placed on the terrain of a hidden basemap`, async () => {
    const {north, south} = await drawLabels(mapView, 'north', [10, -10], 'south');
    expect(north).not.toBeNull();
    expect(south).not.toBeNull();
  });
}
