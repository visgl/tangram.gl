// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {describe, expect, test} from 'vitest';
import {_GlobeViewport as GlobeViewport, WebMercatorViewport} from '@deck.gl/core';
import {getLabelRowArea, LABEL_ROW_MARGIN, MVTLabelLayer} from '../src/mvt-label-layer.ts';
import {PLACEMENT_VIEWPORT_PADDING} from '../src/label-placement.ts';

// A zoom 10 tile at Munich. At view zoom 14 it is 8,192 pixels wide.
const TILE = {x: 544, y: 355, z: 10};
const TILE_PIXELS = 512 * 2 ** (14 - TILE.z);
const WIDTH = 800;
const HEIGHT = 600;

/** The longitude/latitude of a tile-local position. */
function tileLngLat([u, v]: number[]): [number, number] {
  const scale = 2 ** TILE.z;
  const x = (TILE.x + u) / scale;
  const y = (TILE.y + v) / scale;
  const latitude = (360 / Math.PI) * Math.atan(Math.exp((0.5 - y) * 2 * Math.PI)) - 90;
  return [x * 360 - 180, latitude];
}

/** A flat map view centered `dx` screen pixels right of the tile center. */
function viewAt(dx = 0, zoom = 14, extra: Record<string, number> = {}): WebMercatorViewport {
  const [longitude, latitude] = tileLngLat([0.5 + dx / TILE_PIXELS, 0.5]);
  return new WebMercatorViewport({width: WIDTH, height: HEIGHT, longitude, latitude, zoom, ...extra});
}

/** Point labels at tile-local x, on the tile's middle row, named by their offset in pixels. */
const OFFSETS = [0, 300, 700, 1100, 2000];
const features = OFFSETS.map(dx => ({
  geometry: {type: 'Point', coordinates: [0.5 + dx / TILE_PIXELS, 0.5]},
  properties: {name: `p${dx}`}
}));
const tiles = [{index: TILE, features, tile: {id: '544-355-10'}}];

type Harness = {layer: MVTLabelLayer; state: Record<string, any>};

/** Runs `updateState` outside deck.gl, carrying state over as deck.gl does between updates. */
function update(
  viewport: unknown,
  state: Record<string, any> = {},
  props: Record<string, any> = {},
  viewCount = 1
): Harness {
  const layer = new MVTLabelLayer({
    id: 'labels',
    config: {labels: true},
    zoom: 14,
    styleLayer: {layout: {'text-field': '{name}'}},
    tiles,
    ...props
  } as any);
  (layer as any).context = {viewport, deck: {getViewports: () => Array(viewCount).fill(viewport)}};
  (layer as any).state = state;
  (layer as any).setState = (partial: Record<string, any>) => Object.assign(state, partial);
  layer.updateState({changeFlags: {}} as any);
  return {layer, state};
}

const names = (state: Record<string, any>) =>
  state.labelData.map((row: any) => row.__source.object.properties.name);

describe('label rows of a tiles layer near the view', () => {
  test('the margin is wider than the placement padding', () => {
    expect(LABEL_ROW_MARGIN).toBeGreaterThan(PLACEMENT_VIEWPORT_PADDING);
  });

  test('keeps the rows in the view and its margin, and drops the rows far outside', () => {
    const {state} = update(viewAt());
    // Pixels right of the view's right edge: -400, -100, 300, 700 and 1,600.
    expect(names(state)).toEqual(['p0', 'p300', 'p700']);
    expect(state.rowArea).toHaveLength(4);
    // All anchors are still placed for the tile, so that a pan back needs no new anchors.
    expect(state.tileRows.get('544,355,10').rows).toHaveLength(OFFSETS.length);
  });

  test('a small pan keeps the same rows and does not update the layer', () => {
    const {layer, state} = update(viewAt());
    const rows = state.labelData;
    const panned = viewAt(200);
    (layer as any).context.viewport = panned;
    expect(layer.needsRowArea(panned)).toBe(false);
    update(panned, state);
    expect(state.labelData).toBe(rows);
  });

  test('a pan towards far rows brings them in, and a pan back drops them again', () => {
    const {layer, state} = update(viewAt());
    const rowsOfTile = state.tileRows.get('544,355,10').rows;
    const panned = viewAt(1300);
    expect(layer.needsRowArea(panned)).toBe(true);
    update(panned, state);
    // View center at 1,300: offset 0 is 900 pixels left of the view, offset 2,000 is 300 right.
    expect(names(state)).toEqual(['p300', 'p700', 'p1100', 'p2000']);
    // The rows are the tile's rows, not new ones.
    expect(state.labelData[2]).toBe(rowsOfTile[3]);

    const back = viewAt();
    const {layer: next} = update(back, state);
    expect(next.needsRowArea(back)).toBe(false);
    expect(names(state)).toEqual(['p0', 'p300', 'p700']);
    expect(state.labelData[0]).toBe(rowsOfTile[0]);
  });

  test('a zoom in makes the kept area smaller, with the rows of a new layer', () => {
    const {layer, state} = update(viewAt(0, 13));
    expect(names(state)).toEqual(['p0', 'p300', 'p700', 'p1100', 'p2000']);
    const zoomed = viewAt(0, 14);
    expect(layer.needsRowArea(zoomed)).toBe(true);
    update(zoomed, state);
    expect(names(state)).toEqual(names(update(zoomed).state));
    expect(state.rowArea).toEqual(update(zoomed).state.rowArea);
  });

  test('a tile change with a moved view leaves no stale rows', () => {
    const {state} = update(viewAt());
    const panned = viewAt(1300);
    // A new tile list with the same tile: the rows are kept for the view at the update.
    update(panned, state, {tiles: [...tiles]});
    expect(names(state)).toEqual(names(update(panned).state));
  });

  test('a hidden layer keeps its rows until it is shown', () => {
    const {state} = update(viewAt());
    const panned = viewAt(1300);
    const hidden = update(panned, state, {visible: false});
    expect(hidden.layer.needsRowArea(panned)).toBe(false);
    expect(names(state)).toEqual(['p0', 'p300', 'p700']);
    update(panned, state, {visible: true});
    expect(names(state)).toEqual(['p300', 'p700', 'p1100', 'p2000']);
  });

  test('keeps all rows with several views, in a globe view and when the margin reaches the horizon', () => {
    expect(names(update(viewAt(), {}, {}, 2).state)).toHaveLength(OFFSETS.length);
    const [longitude, latitude] = tileLngLat([0.5, 0.5]);
    const globe = new GlobeViewport({width: WIDTH, height: HEIGHT, longitude, latitude, zoom: 14});
    expect(getLabelRowArea(globe as any, LABEL_ROW_MARGIN)).toBeNull();
    const pitched = viewAt(0, 14, {pitch: 60});
    expect(getLabelRowArea(pitched, LABEL_ROW_MARGIN)).toBeNull();
    expect(names(update(pitched).state)).toHaveLength(OFFSETS.length);
    // A view that starts to filter again updates its rows.
    const {layer, state} = update(pitched);
    expect(state.rowArea).toBeNull();
    expect(layer.needsRowArea(viewAt())).toBe(true);
  });

  test('a pitched view near the horizon does not keep its rows again at each frame', () => {
    // At pitch 50 the box with 320 pixels exists and the box with 640 pixels reaches the horizon.
    const near = viewAt(0, 14, {pitch: 50});
    expect(getLabelRowArea(near, 320)).not.toBeNull();
    expect(getLabelRowArea(near, LABEL_ROW_MARGIN)).toBeNull();
    const {layer: a, state: stateA} = update(near);
    expect(stateA.rowArea).toBeNull();
    expect(a.needsRowArea(near)).toBe(false);
    // At pitch 30 the box with 640 pixels exists and the box with 1,280 pixels does not.
    const pitched = viewAt(0, 14, {pitch: 30});
    expect(getLabelRowArea(pitched, 2 * LABEL_ROW_MARGIN)).toBeNull();
    const {layer: b, state: stateB} = update(pitched);
    expect(stateB.rowArea).toHaveLength(4);
    expect(b.needsRowArea(pitched)).toBe(false);
    expect(b.needsRowArea(viewAt(100, 14, {pitch: 30}))).toBe(false);
  });

  test('a pitched view below the horizon keeps the rows of the box of its screen', () => {
    const pitched = viewAt(0, 14, {pitch: 30, bearing: 20});
    const area = getLabelRowArea(pitched, LABEL_ROW_MARGIN)!;
    expect(area).not.toBeNull();
    // Each corner of the screen with its margin lies in the box.
    for (const corner of [
      [-LABEL_ROW_MARGIN, -LABEL_ROW_MARGIN],
      [WIDTH + LABEL_ROW_MARGIN, HEIGHT + LABEL_ROW_MARGIN]
    ]) {
      const [lng, lat] = pitched.unproject(corner);
      const x = (lng + 180) / 360;
      const y = 0.5 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
      expect(x).toBeGreaterThanOrEqual(area[0]);
      expect(x).toBeLessThanOrEqual(area[2]);
      expect(y).toBeGreaterThanOrEqual(area[1]);
      expect(y).toBeLessThanOrEqual(area[3]);
    }
  });

  test('a view with top padding keeps all rows when the margin reaches its real horizon', () => {
    // Padding moves the principal point 150 pixels down. At this pitch the horizon is 1,015
    // pixels above the principal point: above the margin line measured from the screen center
    // (940 pixels), below it measured from the principal point (1,090 pixels).
    const pitch = (Math.atan(900 / 1015) * 180) / Math.PI;
    const padded = viewAt(0, 14, {pitch});
    const [longitude, latitude] = tileLngLat([0.5, 0.5]);
    const viewport = new WebMercatorViewport({
      width: WIDTH,
      height: HEIGHT,
      longitude,
      latitude,
      zoom: 14,
      pitch,
      padding: {top: 300, bottom: 0, left: 0, right: 0}
    } as any);
    expect(getLabelRowArea(viewport, LABEL_ROW_MARGIN)).toBeNull();
    // Without padding the same pitch filters, and every corner of the box is in front of the camera.
    expect(getLabelRowArea(padded, LABEL_ROW_MARGIN)).not.toBeNull();
  });

  test('a data-driven text-font keeps the font of the first row of the tiles, also when the filter drops it', () => {
    const fonts = (dx: number) => (dx === 0 ? 'Font A' : 'Font B');
    const fontTiles = [
      {
        index: TILE,
        features: OFFSETS.map(dx => ({
          geometry: {type: 'Point', coordinates: [0.5 + dx / TILE_PIXELS, 0.5]},
          properties: {name: `p${dx}`, font: fonts(dx)}
        })),
        tile: {id: '544-355-10'}
      }
    ];
    const styleLayer = {
      layout: {
        'text-field': '{name}',
        'text-font': ['case', ['==', ['get', 'font'], 'Font A'], ['literal', ['Font A']], ['literal', ['Font B']]]
      }
    };
    const props = {tiles: fontTiles, styleLayer};
    const state: Record<string, any> = {};
    const at0 = update(viewAt(), state, props);
    expect(at0.layer.getFontStack()).toBe('Font A');
    // At 1,300 pixels the row of offset 0 is dropped; the font stays that of the tiles' first row.
    const panned = update(viewAt(1300), state, props);
    expect(names(state)[0]).toBe('p300');
    expect(panned.layer.getFontStack()).toBe('Font A');
    expect(panned.layer.getFont()).toEqual(at0.layer.getFont());
  });

  test('a pan extends the kept area ahead of the view, so that the rows change less often', () => {
    const {state} = update(viewAt());
    // A pan east out of the first area: the new area takes two margins on the east side.
    const {layer} = update(viewAt(400), state);
    const width = state.rowArea[2] - state.rowArea[0];
    const plain = getLabelRowArea(viewAt(400), LABEL_ROW_MARGIN)!;
    expect(state.rowArea[0]).toBeCloseTo(plain[0], 12);
    expect(state.rowArea[2]).toBeGreaterThan(plain[2]);
    expect(width).toBeCloseTo(((WIDTH + 3 * LABEL_ROW_MARGIN) / (WIDTH + 2 * LABEL_ROW_MARGIN)) * (plain[2] - plain[0]), 9);
    // 900 more pixels east still need no new rows; 1,000 do.
    expect(layer.needsRowArea(viewAt(1300))).toBe(false);
    expect(layer.needsRowArea(viewAt(1400))).toBe(true);
  });

  test('a tile change keeps the kept area while it holds the view', () => {
    const {state} = update(viewAt());
    const area = state.rowArea;
    update(viewAt(200), state, {tiles: [...tiles]});
    expect(state.rowArea).toBe(area);
    expect(names(state)).toEqual(['p0', 'p300', 'p700']);
  });
});
