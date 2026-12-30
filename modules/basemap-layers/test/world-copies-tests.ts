// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView, type Deck} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {describe, expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {createBackendRenderer, SIZE, type BackendPaintTestOptions} from './backend-paint-tests';
import {getColorBox} from './covered-box';
import {toFixtureUrl} from './reference-render/fixtures';

/**
 * The tests of symbols on a map that repeats the world, for one GPU backend. The browser suite of
 * this module runs them on WebGL, and the rendering suite on WebGL and WebGPU.
 *
 * Each test draws two views in one frame: a view over longitude 180, where two copies of the world
 * meet, and below it the same symbols over longitude 0. Both must look the same.
 */

type Camera = {
  /** The center of the view, in pixels to the east of longitude 180 (or 0). */
  x: number;
  zoom: number;
  pitch?: number;
  bearing?: number;
};

type SymbolKind = {
  name: string;
  /** The place on a flat map, in pixels to the east of longitude 180 (or 0), and to the north. */
  place: [number, number];
  color: string;
  layout: Record<string, unknown>;
  paint?: Record<string, unknown>;
  isLine?: boolean;
};

/** The channel of a pixel that shows each symbol. */
const COLORS = ['#ff0000', '#00ff00', '#0000ff'];

const ICON = {'icon-image': 'disc'};
const TEXT = {'text-field': 'HH', 'text-size': 16};

/** The degrees of longitude in a pixel. Near the equator, those of latitude are the same. */
const getDegrees = (zoom: number) => 360 / (512 * 2 ** zoom);

function getStyle(kinds: SymbolKind[], zoom: number): any {
  const degrees = getDegrees(zoom);
  const features = kinds.flatMap(({name, place: [x, y], isLine}) =>
    [180, 0].map(middle => {
      const getPosition = (pixels: number) => [middle + pixels * degrees, y * degrees];
      return {
        type: 'Feature',
        properties: {name},
        geometry: isLine
          ? {type: 'LineString', coordinates: [getPosition(x - 20), getPosition(x + 20)]}
          : {type: 'Point', coordinates: getPosition(x)}
      };
    })
  );
  return {
    version: 8,
    sprite: toFixtureUrl('https://sprites/sdf-disc'),
    sources: {places: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layers: kinds.map(({name, color, layout, paint}) => ({
      id: name,
      type: 'symbol',
      source: 'places',
      filter: ['==', ['get', 'name'], name],
      layout: {'text-allow-overlap': true, 'icon-allow-overlap': true, ...layout},
      paint: {'text-color': color, 'icon-color': color, ...paint}
    }))
  };
}

/** Registers the tests of the copies of the world for one GPU backend. */
export function defineWorldCopiesTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  /** The pictures of the views over longitude 180 and over longitude 0, both at the top left. */
  async function draw(
    kinds: SymbolKind[],
    {x, ...camera}: Camera,
    inspect?: (deck: Deck<any>) => Promise<void>
  ): Promise<ImageData[]> {
    const height = SIZE / 2;
    const degrees = getDegrees(camera.zoom);
    const longitude = x * degrees;
    const layers = [
      // Each copy of the world covers what reaches into it from the west.
      new SolidPolygonLayer<number[]>({
        id: 'sea',
        data: [[180, -300, 300], [-180, 0, 300], [0, -300, 300]],
        getPolygon: ([middle, ...ends]) => {
          const [west, east, north] = [...ends, 300].map(pixels => pixels * degrees);
          return [
            [middle + west, -north],
            [middle + east, -north],
            [middle + east, north],
            [middle + west, north]
          ];
        },
        getFillColor: [0, 0, 0]
      }),
      new BasemapLayer({
        id: 'basemap',
        mode: 'map',
        style: getStyle(kinds, camera.zoom),
        labelPlacementInterval: 0,
        pickable: true,
        // It must not take a symbol of the copy to the west back to its own longitude.
        getStyleLayerProps: () => ({wrapLongitude: true})
      })
    ];
    const image = await render(layers, {
      view: [
        new MapView({id: 'over-180', repeat: true, height}),
        new MapView({id: 'over-0', repeat: true, height, y: height})
      ] as any,
      viewState: {
        // As a map controller gives it: between -180 and 180.
        'over-180': {longitude: longitude + (x < 0 ? 180 : -180), latitude: 0, ...camera},
        'over-0': {longitude, latitude: 0, ...camera}
      },
      inspect
    });
    return [0, height].map(
      y => new ImageData(image.data.slice(y * SIZE * 4, (y + height) * SIZE * 4), SIZE, height)
    );
  }

  describe(`${deviceType}: a map that repeats the world`, () => {
    test('draws the symbols on both sides of longitude 180, and picks them', async () => {
      const places = [-30, -2, 26];
      const center = -2;
      const picked: string[] = [];
      // The text is picked by its background, in the gap between its letters.
      const layouts = [ICON, {...TEXT, 'text-field': 'H H'}, ICON];
      const images = await draw(
        ['west', 'over', 'east'].map((name, i) => ({
          name,
          place: [places[i], 0],
          color: COLORS[i],
          layout: layouts[i]
        })),
        {x: center, zoom: 4},
        async deck => {
          for (const place of [-2, 26, 46]) {
            const info: any = await deck.pickObjectAsync({
              x: SIZE / 2 + place - center,
              y: SIZE / 4,
              radius: 0
            });
            picked.push(info?.object?.properties?.name ?? 'none');
          }
        }
      );
      places.forEach((place, channel) => {
        const [box, expected] = images.map(image => getColorBox(image, channel));
        const message = JSON.stringify({box, expected});
        box.forEach((value, i) => expect(Math.abs(value - expected[i]), message).toBeLessThan(0.1));
        const x = SIZE / 2 + place - center;
        expect(Math.abs((box[0] + box[2]) / 2 - x), message).toBeLessThan(0.5);
      });
      expect(picked).toEqual(['over', 'east', 'none']);
    });

    test('draws each kind of symbol over longitude 180 on a pitched map', async () => {
      const kinds: Omit<SymbolKind, 'place' | 'color'>[] = [
        {name: 'a translated icon', layout: ICON, paint: {'icon-translate': [6, 0]}},
        {
          name: 'text along a line',
          layout: {...TEXT, 'symbol-placement': 'line-center'},
          isLine: true
        },
        {
          name: 'text that faces the viewer and turns with the map',
          layout: {
            ...TEXT,
            'text-rotation-alignment': 'map',
            'text-pitch-alignment': 'viewport',
            'text-rotate': 30
          }
        }
      ];
      // The copy to the east of longitude 180 has the center of the view, and draws the symbols of
      // the copy to the west. At this zoom, 32 bits do not hold the distance of one world.
      const [actual, expected] = await draw(
        kinds.map((kind, i) => ({...kind, place: [-2, (i - 1) * 41], color: COLORS[i]})),
        {x: 2, zoom: 17, pitch: 50, bearing: -70}
      );
      kinds.forEach(({name}, channel) => {
        let [sum, difference] = [0, 0];
        for (let i = channel; i < expected.data.length; i += 4) {
          sum += expected.data[i];
          difference += Math.abs(expected.data[i] - actual.data[i]);
        }
        expect.soft(sum / 255, name).toBeGreaterThan(50);
        expect.soft(difference / sum, name).toBeLessThan(0.02);
      });
    });
  });
}
