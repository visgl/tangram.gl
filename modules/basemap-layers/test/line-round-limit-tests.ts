// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {MapView} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {BasemapLayer} from '../src/basemap-layer';
import {type BackendPaintTestOptions, SIZE, createBackendRenderer} from './backend-paint-tests';

/**
 * `line-round-limit` for one GPU backend. The browser suite of this module runs this test on the
 * backend of its test lane, and the rendering suite on WebGL and WebGPU. One frame has all lines: the
 * software GPU of the rendering suite needs seconds to compile their shaders.
 */

const ZOOM = 10;
/** The middle of a tile. */
const CENTER = 180 / 2 ** ZOOM;
const RADIUS = 6;

/** The lines of a row, one for each column. They have a right angle: a miter of 1.414 half widths. */
const MITER = {column: 0, join: 'miter', roundLimit: 1.05, miterLimit: 2};
const ROUND = {column: 1, join: 'round', roundLimit: 1.4, miterLimit: 2};
const LIMITED = {column: 2, join: 'round', roundLimit: 1.43, miterLimit: 2};
const BEVELLED = {column: 3, join: 'round', roundLimit: 1.43, miterLimit: 1.2};

/** The points of a line, in pixels east and north of its corner. */
const CORNER = [[-10, -10], [0, 0], [10, -10]];
/** The inner corner of the join is past the start of the first segment. */
const SHORT_SEGMENT = [[-1, -1], [0, 0], [10, -10]];

type Row = {path: number[][]; lines: (typeof MITER)[]; paint: Record<string, unknown>};
/** The rows with a line of each shape. */
const SHAPE_ROWS: Row[] = [{}, {'line-offset': 3}].map(paint => ({
  path: CORNER,
  lines: [MITER, ROUND, LIMITED, BEVELLED],
  paint
}));
/** The rows with a line of a miter join and one of a round join below the limit. */
const LIMIT_ROWS: Row[] = [
  ...SHAPE_ROWS,
  {path: SHORT_SEGMENT, lines: [MITER, LIMITED], paint: {}}
];
/** The gap of 14 pixels starts 9 pixels before the corner and ends 5 pixels after it. */
const DASHED_ROW: Row = {
  path: CORNER,
  lines: [LIMITED],
  paint: {'line-dasharray': [5 / (2 * RADIUS), 14 / (2 * RADIUS)]}
};
/** The width and the height of the part of the frame that a line has. */
const CELL_SIZE = SIZE / 4;

/** The style layer and the source of a row of lines. */
function createRow({path, lines, paint}: Row, row: number) {
  const degreesPerPixel = 360 / (512 * 2 ** ZOOM);
  const features = lines.map(properties => {
    // The corner, in pixels east and north of the center of the view.
    const x = (properties.column + 0.5) * CELL_SIZE - SIZE / 2;
    const y = SIZE / 2 - (row + 0.5) * CELL_SIZE;
    return {
      type: 'Feature',
      properties,
      geometry: {
        type: 'LineString',
        coordinates: path.map(([dx, dy]) => [
          CENTER + (x + dx) * degreesPerPixel,
          CENTER + (y + dy) * degreesPerPixel
        ])
      }
    };
  });
  const id = `row-${row}`;
  return {
    source: {[id]: {type: 'geojson', data: {type: 'FeatureCollection', features}}},
    layer: {
      id,
      type: 'line',
      source: id,
      layout: {
        'line-join': ['get', 'join'],
        'line-miter-limit': ['get', 'miterLimit'],
        'line-round-limit': ['get', 'roundLimit']
      },
      paint: {'line-width': 2 * RADIUS, 'line-color': '#000000', ...paint}
    }
  };
}

/** How much of each pixel a line covers, from 0 to 1. */
function getCoverage({data}: ImageData, {column}: typeof MITER, row: number): number[] {
  return Array.from({length: CELL_SIZE ** 2}, (_, index) => {
    const x = column * CELL_SIZE + (index % CELL_SIZE);
    const y = row * CELL_SIZE + Math.floor(index / CELL_SIZE);
    return 1 - data[4 * (y * SIZE + x)] / 255;
  });
}

function getSum(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0);
}

/** Registers the test of `line-round-limit` for one GPU backend. */
export function defineLineRoundLimitTests(options: BackendPaintTestOptions): void {
  const {deviceType} = options;
  const render = createBackendRenderer(options);

  const draw = (lines: Row[]) => {
    const rows = lines.map(createRow);
    const basemap = new BasemapLayer({
      id: 'basemap',
      mode: 'map',
      style: {
        version: 8,
        sources: Object.assign({}, ...rows.map(({source}) => source)),
        layers: [
          {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
          ...rows.map(({layer}) => layer)
        ]
      } as any
    });
    return render([basemap], {
      view: new MapView({id: 'round-limit'}),
      viewState: {longitude: CENTER, latitude: CENTER, zoom: ZOOM}
    });
  };

  test(`${deviceType}: a round join below line-round-limit has the shape of a miter join`, async () => {
    const image = await draw([...LIMIT_ROWS, DASHED_ROW]);
    LIMIT_ROWS.forEach((_, row) => {
      const miter = getCoverage(image, MITER, row);
      const limited = getCoverage(image, LIMITED, row);
      const differences = miter.map((value, index) => Math.abs(value - limited[index]));
      expect(getSum(miter), `row ${row}`).toBeGreaterThan(80);
      expect(getSum(differences), `row ${row}`).toBeLessThan(1);
    });
    SHAPE_ROWS.forEach(({paint}, row) => {
      const [miter, round, bevelled] = [MITER, ROUND, BEVELLED].map(line =>
        getSum(getCoverage(image, line, row))
      );
      const text = JSON.stringify(paint);
      // The area of the miter outside the round join is 7.7 pixels.
      expect(Math.abs(miter - round - RADIUS ** 2 * (1 - Math.PI / 4)), text).toBeLessThan(2);
      // Outside the bevel, it is 18 pixels. The two backends antialias a bevel differently.
      expect(miter - bevelled, text).toBeGreaterThan(12);
      expect(miter - bevelled, text).toBeLessThan(24);
    });
    // The gap at the corner goes on to the tip of the miter.
    const dashes = getCoverage(image, LIMITED, LIMIT_ROWS.length);
    const join = dashes.filter((_, index) => {
      const x = (index % CELL_SIZE) + 0.5 - CELL_SIZE / 2;
      const y = CELL_SIZE / 2 - 0.5 - Math.floor(index / CELL_SIZE);
      return y > Math.abs(x);
    });
    expect(getSum(dashes)).toBeGreaterThan(80);
    expect(getSum(join)).toBeLessThan(1);
  });

  test(`${deviceType}: a blurred round join below line-round-limit fades as a miter join`, async () => {
    const image = await draw([{path: CORNER, lines: [MITER, LIMITED], paint: {'line-blur': RADIUS}}]);
    const miter = getCoverage(image, MITER, 0);
    const limited = getCoverage(image, LIMITED, 0);
    expect(getSum(miter)).toBeGreaterThan(40);
    const differences = miter.map((value, index) => Math.abs(value - limited[index]));
    expect(getSum(differences)).toBeLessThan(1);
  });
}
