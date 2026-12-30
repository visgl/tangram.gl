// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_GlobeView as GlobeView, MapView} from '@deck.gl/core';
import {test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {
  type BackendPaintTestOptions,
  createBackendRenderer,
  expectColor,
  pixel
} from './backend-paint-tests';

/**
 * The tests of a GeoJSON source with a `filter`, `clusterProperties` and a `promoteId`, for one GPU
 * backend. The browser suite of this module runs them on WebGL, and the rendering suite on WebGL and
 * WebGPU.
 */

const point = (longitude: number, latitude: number, properties: Record<string, unknown>) => ({
  type: 'Feature',
  properties: {open: true, ...properties},
  geometry: {type: 'Point', coordinates: [longitude, latitude]}
});

/** A cluster of three points, a cluster of two, and one point. The filter rejects the closed ones. */
const DATA = {
  type: 'FeatureCollection',
  features: [
    point(-5.1, 5, {name: 'a', size: 1}),
    point(-5, 5, {name: 'b', size: 5}),
    point(-4.9, 5, {name: 'c', size: 3}),
    point(4.9, 5, {name: 'd', size: 2}),
    point(5, 5, {name: 'e', size: 100, open: false}),
    point(5.1, 5, {name: 'f', size: 4}),
    point(-5, -5, {name: 'g', size: 7}),
    point(5, -5, {name: 'h', size: 7, open: false})
  ]
};

/** The places of the clusters and of the points in the canvas, at zoom 2, and their colors. */
const PLACES: Record<string, {position: [number, number]; color: number[]}> = {
  'the cluster of three points': {position: [35, 35], color: [0, 128, 0]},
  'the cluster of two points': {position: [92, 35], color: [0, 0, 255]},
  'the point with a state': {position: [35, 92], color: [255, 0, 255]},
  'the point that the filter rejects': {position: [92, 92], color: [255, 255, 255]}
};

/** A circle whose color tells if a cluster has the count, the sum and the names of its points. */
function getStyle(separator: string): any {
  const isCluster = (count: number, sum: number, names: string[]) => [
    'all',
    ['==', ['get', 'point_count'], count],
    ['==', ['get', 'sum'], sum],
    ['==', ['get', 'names'], names.join(separator)]
  ];
  return {
    version: 8,
    sources: {
      places: {
        type: 'geojson',
        data: DATA,
        promoteId: {_geojsonTileLayer: 'name'},
        filter: ['get', 'open'],
        cluster: true,
        clusterRadius: 20,
        clusterProperties: {
          sum: ['+', ['get', 'size']],
          names: [
            ['concat', ['accumulated'], ...(separator ? [separator] : []), ['get', 'names']],
            ['get', 'name']
          ]
        }
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'places',
        type: 'circle',
        source: 'places',
        paint: {
          'circle-radius': 8,
          'circle-color': [
            'case',
            isCluster(3, 9, ['a', 'b', 'c']),
            '#008000',
            isCluster(2, 6, ['d', 'f']),
            '#0000ff',
            ['boolean', ['feature-state', 'selected'], false],
            '#ff00ff',
            '#ff0000'
          ]
        }
      }
    ]
  };
}

/** Registers the tests of the clusters of a GeoJSON source for one GPU backend. */
export function defineGeoJsonClusterTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  test.each(['map', 'globe'])(
    `${options.deviceType}: clusters have the properties of the points that the filter selects, on a %s`,
    async viewType => {
      // The worker reduces with operators. With a separator, the main thread reduces the names. The
      // tiles are the same for each view, so the globe does not draw them.
      for (const separator of viewType === 'map' ? ['', ' '] : ['']) {
        const layer = new BasemapLayer({
          id: `basemap${separator && '-expression'}`,
          style: getStyle(separator),
          featureState: {places: {g: {selected: true}}}
        } as any);
        const image = await render([layer], {
          view: viewType === 'map' ? new MapView() : new GlobeView({resolution: 10} as any),
          viewState: {longitude: 0, latitude: 0, zoom: 2},
          update: Boolean(separator)
        });
        for (const {position, color} of Object.values(PLACES)) {
          expectColor(pixel(image, ...position), color);
        }
      }
    }
  );
}
