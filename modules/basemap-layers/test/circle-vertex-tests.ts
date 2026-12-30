// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  _CustomProjectionView as CustomProjectionView,
  _GlobeView as GlobeView,
  MapView,
  type View
} from '@deck.gl/core';
import {describe, expect, test, vi} from 'vitest';
import {BasemapLayer} from '../src/index';
import {
  type BackendPaintTestOptions,
  SIZE,
  createBackendRenderer,
  pixel
} from './backend-paint-tests';
import {HighlightBasemapLayer} from './geometry-detach-fixture';

/**
 * The tests of the circles that a `circle` layer draws at the vertices of a line or polygon, as
 * MapLibre GL JS, for one GPU backend. The browser suite of this module runs them on WebGL, and the
 * rendering suite on WebGL and WebGPU.
 */

const BACKGROUND_COLOR = [32, 64, 96];
const RADIUS = 8;
/** Half red over the background: a circle that two tiles draw is darker. */
const CIRCLE_COLOR = [144, 32, 48];

type VertexView = {
  name: string;
  view: View;
  viewState: Record<string, unknown>;
  center: number[];
  /** The distance of the ends of the line from the center, in degrees of longitude. */
  reach: number;
};

/** Four tiles of the zoom level of the views meet at the center of the map and of the globe. */
const VIEWS: VertexView[] = [
  {
    name: 'map',
    view: new MapView({id: 'circle-vertices-map'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    center: [0, 0],
    reach: 0.9
  },
  {
    name: 'globe',
    view: new GlobeView({id: 'circle-vertices-globe'}),
    viewState: {longitude: 0, latitude: 0, zoom: 5},
    center: [0, 0],
    reach: 0.9
  },
  {
    name: 'projected view',
    view: new CustomProjectionView({id: 'circle-vertices-projected', crs: 'EPSG:32632'}),
    viewState: {center: [11.25, 48, 0], zoom: 5},
    center: [11.25, 48],
    // The basemap adds vertices to an edge longer than 1/16 of a tile for this view.
    reach: 1.7
  }
];

/** Registers the tests of circles at vertices for one GPU backend. */
export function defineCircleVertexTests(options: BackendPaintTestOptions): void {
  const render = createBackendRenderer(options);

  describe(`${options.deviceType}: circles at the vertices of a line`, () => {
    test.each(VIEWS)('one at each vertex, and none between them, in a $name', async vertexView => {
      const {view, viewState, center, reach} = vertexView;
      // With a bend: the tiler removes the vertices between the ends of a straight line.
      const vertices = [[-reach, -0.5], [0, 0], [reach, -0.5]].map(([lng, lat]) => [
        center[0] + lng,
        center[1] + lat
      ]);
      const basemap = new BasemapLayer({
        id: 'basemap',
        style: {
          version: 8,
          sources: {line: {type: 'geojson', data: {type: 'LineString', coordinates: vertices}}},
          layers: [
            {
              id: 'background',
              type: 'background',
              paint: {'background-color': `rgb(${BACKGROUND_COLOR})`}
            },
            {
              id: 'vertices',
              type: 'circle',
              source: 'line',
              paint: {'circle-color': 'rgba(255, 0, 0, 0.5)', 'circle-radius': RADIUS}
            }
          ]
        }
      } as any);
      const image = await render([basemap], {view, viewState});

      const viewport = view.makeViewport({width: SIZE, height: SIZE, viewState})!;
      const centers = vertices.map(vertex => viewport.project(vertex));
      const wrong = {circle: 0, background: 0};
      const isColor = (color: number[], expected: number[]) =>
        expected.every((value, channel) => Math.abs(value - color[channel]) <= 2);
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const distance = Math.min(
            ...centers.map(([cx, cy]) => Math.hypot(x + 0.5 - cx, y + 0.5 - cy))
          );
          const color = pixel(image, x, y);
          if (distance < RADIUS - 1.5 && !isColor(color, CIRCLE_COLOR)) wrong.circle++;
          if (distance > RADIUS + 1.5 && !isColor(color, BACKGROUND_COLOR)) wrong.background++;
        }
      }
      expect(wrong, 'pixels of another color').toEqual({circle: 0, background: 0});
    });
  });

  describe(`${options.deviceType}: picking circles`, () => {
    const map = {
      view: new MapView({id: 'circle-picking'}),
      viewState: {longitude: 0, latitude: 0, zoom: 5}
    };
    const project = (position: number[]) =>
      map.view.makeViewport({width: SIZE, height: SIZE, viewState: map.viewState})!.project(position);

    test('a feature is picked once, and a hover highlights all of its circles', async () => {
      const ring = [[0.2, 0.2], [0.9, 0.2], [0.9, 0.9], [0.2, 0.9], [0.2, 0.2]];
      const line = [[0.2, 0.4], [0.55, 0.3], [0.9, 0.6]];
      const point = [0.55, 0.6];
      // The circles are drawn in another order than the features.
      const getFeature = (id: number, type: string, coordinates: unknown, order: number) => ({
        type: 'Feature',
        id,
        properties: {order},
        geometry: {type, coordinates}
      });
      let hovered: any = null;
      const basemap = new HighlightBasemapLayer({
        id: 'basemap',
        pickable: true,
        autoHighlight: true,
        highlight: {autoHighlight: true, highlightColor: [0, 255, 0, 255]},
        onHover: (info: any) => {
          hovered = info;
        },
        style: {
          version: 8,
          sources: {
            tiles: {
              type: 'geojson',
              data: {
                type: 'FeatureCollection',
                features: [
                  getFeature(1, 'Point', point, 2),
                  getFeature(2, 'Polygon', [ring], 1),
                  getFeature(3, 'LineString', line, 0)
                ]
              }
            }
          },
          layers: [
            {
              id: 'circles',
              type: 'circle',
              source: 'tiles',
              layout: {'circle-sort-key': ['get', 'order']},
              paint: {'circle-color': '#0000ff', 'circle-radius': 5}
            }
          ]
        }
      } as any);
      let picked: any[] = [];
      await render([basemap], {
        ...map,
        inspect: async deck => {
          picked = await deck.pickObjectsAsync({x: 0, y: 0, width: SIZE, height: SIZE});
          // The handler of deck.gl's event manager. The next frame picks in hover mode.
          const [x, y] = project(ring[2]);
          (deck as any)._onPointerMove({
            type: 'pointermove',
            offsetCenter: {x, y},
            leftButton: false,
            rightButton: false,
            rootElement: (deck as any).getCanvas()
          });
          await vi.waitFor(() => expect(hovered?.object).toBeTruthy(), {timeout: 30_000});
        }
      });
      expect(picked.map(info => info.object.id).sort()).toEqual([1, 2, 3]);
      // The first of the rows of the polygon, after the three rows of the line.
      expect(hovered.index).toBe(3);
      expect(hovered.object.id).toBe(2);
      expect(hovered.basemapFeature).toMatchObject({id: 2, styleLayerId: 'circles'});

      const image = await render([basemap], {update: true});
      const getColor = (position: number[]) => {
        const [x, y] = project(position);
        return pixel(image, Math.floor(x), Math.floor(y));
      };
      for (const vertex of ring) {
        expect(getColor(vertex), `color of the polygon at ${vertex}`).toEqual([0, 255, 0]);
      }
      for (const vertex of [...line, point]) {
        expect(getColor(vertex), `color of another feature at ${vertex}`).toEqual([0, 0, 255]);
      }
    });

    test('a circle is picked where it reaches over the edge of its tile', async () => {
      // Two tiles meet at longitude 0.
      const center = [0.1, 0.5];
      const basemap = new BasemapLayer({
        id: 'basemap',
        pickable: true,
        style: {
          version: 8,
          sources: {
            point: {
              type: 'geojson',
              data: {
                type: 'Feature',
                properties: {name: 'near an edge'},
                geometry: {type: 'Point', coordinates: center}
              }
            }
          },
          layers: [
            {id: 'circle', type: 'circle', source: 'point', paint: {'circle-radius': 12}}
          ]
        }
      } as any);
      const [x, y] = project(center);
      const [edge] = project([0, 0]);
      expect(edge).toBeGreaterThan(x - 8);
      const picks: any[] = [];
      await render([basemap], {
        ...map,
        inspect: async deck => {
          for (const offset of [0, -8]) {
            const info: any = await deck.pickObjectAsync({x: x + offset, y, radius: 0});
            const {x: column, y: row, z: level} = info?.sourceTile?.index ?? {};
            picks.push([info?.object?.properties?.name, column, row, level]);
          }
        }
      });
      // The tile of the center of the circle, east of the edge.
      const pick = ['near an edge', 16, 15, 5];
      expect(picks).toEqual([pick, pick]);
    });
  });
}
