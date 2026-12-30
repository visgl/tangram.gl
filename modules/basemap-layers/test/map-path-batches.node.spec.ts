// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Matrix4} from '@math.gl/core/matrix';
import type {Feature} from 'geojson';
import type {Layer} from '@deck.gl/core';
import {expect, test} from 'vitest';
import {ClipExtension} from '@deck.gl/extensions';
import {GeoJsonLayer} from '@deck.gl/layers';
import {LineRoundLimitExtension} from '../src/line-round-limit-extension';
import {TileClipExtension} from '../src/tile-clip-extension';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';
import {isSameProps} from '../src/globe-layers';
import {MAX_FILL_RINGS, getFillRings} from '../src/fill-rings';
import {MapPathBatches, getPathDraw, getPathOwner} from '../src/map-path-batches';

const paint = {};
const extensions = [new TileClipExtension(),new ZoomPaintExtension()];

function makeTile(x: number, group = 'road', single = false, extra: object = {}) {
  const id = x + '-1-4';
  const data: Feature[] = [
    {type: 'Feature', geometry: {type: 'LineString', coordinates: [[0, 0], [0.5, 0.5]]}, properties: {x}},
    {type: 'Feature', geometry: {type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]]]}, properties: {x}}
  ];
  const options = {
    id: 'example-' + id + '-' + group,
    tile: {id, index: {x, y: 1, z: 4}},
    styleLayerIds: single ? [group] : [group, group + '-secondary'],
    styleLayerParts: single ? null : new Uint16Array([0, 1]), getStylePart: 0,
    styleLayerIndex: 4, data, extensions, zoomPaint: paint, stroked: true, filled: false,
    clipBounds: [0, 0, 1, 1], drawsLineStrings: true, pickable: true,
    modelMatrix: new Matrix4().scale([32, -32, 1]),
    getLineColor: [0, 0, 0, 0] as [number, number, number, number],
    coordinateSystem: 'cartesian' as const, coordinateOrigin: [32 * x, 0, 0] as [number, number, number],
    ...extra
  };
  return new GeoJsonLayer(options);
}

test('A tile arrival appends only its rows and keeps the coordinate origin and prior picks', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2), c = makeTile(3);
  const shown = () => true;
  const first = batches.collect([a,b], shown, isSameProps);
  expect(first).toHaveLength(1);
  expect(getPathDraw(a)).toBe(first[0]);
  const batch = [...batches.current.values()][0];
  // The origin is the corner of the block of 16 x 16 tiles, at x = 0. Tile 2 moves by 2 tiles.
  expect(batch.origin).toEqual([0, 0, 0]);
  expect(batch.rows[3].geometry.coordinates).toEqual([[[2,0],[3,1]]]);
  expect(batch.rows[3].paint[0]).toBe(1);
  const next = batches.collect([a,b,c], shown, isSameProps);
  expect(next).toHaveLength(1);
  const updated = [...batches.current.values()][0];
  expect(updated.origin).toEqual(batch.origin);
  expect(updated.rows[3]).toBe(batch.rows[3]);
  expect(next[0].props._dataDiff?.(updated.rows, batch.rows)).toEqual([{startRow: 4, endRow: 6}]);
  expect(getPathOwner(next[0], 3)?.layer).toBe(b);
  expect(getPathOwner(next[0], 3)?.index).toBe(1);
  expect(getPathOwner(next[0], 4)?.layer).toBe(c);
  expect(getPathOwner(next[0], 6)).toBeNull();
  expect(batches.collect([a,b,c], shown, isSameProps)[0]).toBe(next[0]);
  for (const tile of [a, b, c]) expect(getPathDraw(tile)).toBe(next[0]);
});

test('Hiding a tile preserves rows and eviction clears its pick owner', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2);
  const [original] = batches.collect([a,b], () => true, isSameProps);
  const [off] = batches.collect([a,b], () => false, isSameProps);
  expect(off.props.visible).toBe(false);
  expect(off.props.updateTriggers.getPathTile).toBe(original.props.updateTriggers.getPathTile);
  const [hidden] = batches.collect([a,b], tile => tile.index.x === 2, isSameProps);
  expect(hidden.props.data).toBe(original.props.data);
  expect(getPathOwner(hidden, 0)).toBeNull();
  expect(getPathOwner(original, 0)?.layer).toBe(a);
  const [shown] = batches.collect([a,b], () => true, isSameProps);
  expect(getPathOwner(shown, 0)?.layer).toBe(a);
  const [evicted] = batches.collect([b], () => true, isSameProps);
  expect(getPathOwner(evicted, 0)).toBeNull();
  expect(getPathOwner(evicted, 2)?.layer).toBe(b);
  expect(evicted.props.data).not.toBe(original.props.data);
  expect(evicted.props._dataDiff?.(evicted.props.data, original.props.data)).toEqual([{startRow: 0, endRow: 2}]);
  expect(batches.collect([], () => true, isSameProps)).toEqual([]);
  expect(batches.current.size).toBe(0);
});

test('Styles stay separate and incompatible paint and excess tiles keep their original draws', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2, 'bridge');
  const c = makeTile(3).clone({getLineWidth: 2});
  const shown = () => true;
  const list = batches.collect([a,b,c], shown, isSameProps);
  expect(list).toHaveLength(3);
  expect(list[0]).toBe(a);
  expect(list[2]).toBe(c);
  expect(getPathOwner(list[1],0)?.layer).toBe(b);
  const tiles = Array.from({length: 9}, (_,i) => makeTile(i));
  expect(batches.collect(tiles, shown, isSameProps)).toEqual(tiles);
  expect(getPathDraw(tiles[0])).toBeUndefined();
});

test('Lines with a round limit share a draw, which keeps the limit', () => {
  const batches = new MapPathBatches();
  const round = {
    extensions: [...extensions, new LineRoundLimitExtension()],
    lineJointRounded: 1.05,
    lineRoundLimit: 1.05
  };
  const a = makeTile(1, 'road', false, round), b = makeTile(2, 'road', false, round);
  // The sublayers of another line shape have another id (see `getLineShapeKey`).
  const c = makeTile(3, 'road-1.5', false, {...round, lineJointRounded: 1.5, lineRoundLimit: 1.5});
  const list = batches.collect([a, b, c], () => true, isSameProps);
  expect(list).toHaveLength(2);
  expect(getPathDraw(a)).toBe(list[0]);
  expect(getPathDraw(b)).toBe(list[0]);
  expect((list[0].props as any).lineJointRounded).toBe(1.05);
  expect(
    list[0].props.extensions.some(extension => extension instanceof LineRoundLimitExtension)
  ).toBe(true);
  expect(getPathDraw(c)).toBe(list[1]);
  expect((list[1].props as any).lineJointRounded).toBe(1.5);
});

test('A replacement changes only the vacant range and leaves the old pick owner available', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2), c = makeTile(3), d = makeTile(4);
  const shown = () => true;
  const [first] = batches.collect([a, b, c], shown, isSameProps);
  const before = [...batches.current.values()][0];
  const [off] = batches.collect([a, c], shown, isSameProps);
  expect(getPathDraw(b)).toBeUndefined();
  expect(getPathDraw(c)).toBe(off);
  const cleared = [...batches.current.values()][0];
  expect(cleared.rows[2].geometry).not.toBe(before.rows[2].geometry);
  expect(cleared.rows[2].paint).toEqual([0, 0, 0, 0]);
  const [next] = batches.collect([a, d, c], shown, isSameProps);
  const after = [...batches.current.values()][0];
  expect(after.rows).toHaveLength(6);
  expect(after.rows[4]).toBe(before.rows[4]);
  expect(after.rows[2].geometry.coordinates).toEqual([[4, 0], [4.5, 0.5]]);
  expect(next.props._dataDiff?.(after.rows, cleared.rows)).toEqual([{startRow: 2, endRow: 4}]);
  expect(getPathOwner(first, 3)?.layer).toBe(b);
  expect(getPathOwner(off, 3)).toBeNull();
  expect(getPathOwner(next, 3)?.layer).toBe(d);
  expect(getPathOwner(next, 4)?.layer).toBe(c);
  batches.collect([], shown, isSameProps);
  expect(getPathDraw(c)).toBeUndefined();
  expect(getPathOwner(next, 4)?.layer).toBe(c);
});

test('A change in line closure or multi-line part count cannot move later paths', () => {
  const shown = () => true;
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2), c = makeTile(3);
  const data = (layer: typeof a) => Array.from(layer.props.data as Feature[]);
  const triangle = [[0, 0], [1, 1], [0, 0]];
  const open = [[0, 0], [1, 1], [0, 1]];
  const closedLine = makeTile(4), openLine = makeTile(5);
  data(closedLine)[0].geometry = {type: 'LineString', coordinates: triangle};
  data(openLine)[0].geometry = {type: 'LineString', coordinates: open};
  data(c)[1].geometry = {type: 'MultiLineString', coordinates: [open, open]};
  batches.collect([closedLine, a, b], shown, isSameProps);
  const [updated] = batches.collect([b, openLine, c], shown, isSameProps);
  const after = [...batches.current.values()][0];
  expect(after.rows).toHaveLength(10);
  expect(getPathOwner(updated, 4)?.layer).toBe(b);
  expect(updated.props._dataDiff?.(after.rows, [])).toEqual([
    {startRow: 0, endRow: 4}, {startRow: 6, endRow: 10}
  ]);
});

test('A full group can reuse matching slots without a new batch', () => {
  const batches = new MapPathBatches();
  const tiles = Array.from({length: 8}, (_, i) => makeTile(i));
  const shown = () => true;
  const [original] = batches.collect(tiles, shown, isSameProps);
  const replacements = [makeTile(8), ...tiles.slice(1, 7), makeTile(9)];
  const result = batches.collect(replacements, shown, isSameProps);
  expect(result).toHaveLength(1);
  expect(result[0].id).toBe(original.id);
  expect(getPathOwner(result[0], 0)?.layer).toBe(replacements[0]);
  expect(getPathOwner(result[0], 15)?.layer).toBe(replacements[7]);
  expect([...batches.current.values()][0].rows).toHaveLength(16);
});

test('Only a single-style polygon stroke can use the constant tile input', () => {
  const batches = new MapPathBatches();
  const tile = makeTile(1, 'boundary');
  const polygon: Feature = {type: 'Feature', properties: {},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]]}};
  const single = makeTile(2, 'boundary', true).clone({data: [polygon]});
  const mixed = tile.clone({data: [polygon]});
  const shown = () => true;
  const [draw, unchanged] = batches.collect([single, mixed], shown, isSameProps);
  expect(draw.id).toBe(single.id);
  expect(draw.props.data).toBe(single.props.data);
  expect(draw.props).toMatchObject({getPathTile: [0, 0, 0, 1]});
  expect(unchanged).toBe(mixed);
  expect(batches.collect([single], shown, isSameProps)[0]).toBe(draw);
});

test('A layer that clips by instance, or that clips two times, keeps its own draw', () => {
  const batches = new MapPathBatches();
  const polygon: Feature = {type: 'Feature', properties: {},
    geometry: {type: 'Polygon', coordinates: [[[0, 0], [0, 1], [1, 1], [0, 0]]]}};
  const collect = (clipByInstance?: boolean, props = {}) => {
    const stroke = makeTile(1, 'boundary', true, {clipByInstance}).clone({data: [polygon], ...props});
    const lines = [2, 3].map(x => makeTile(x, 'road', false, {clipByInstance}).clone(props));
    const layers = [stroke, ...lines];
    return {layers, drawn: batches.collect(layers, () => true, isSameProps)};
  };
  // The rows of a shared draw move to the origin of the group, and one test of the clip bounds
  // for a path cannot follow them.
  const own = collect(true);
  expect(own.drawn).toEqual(own.layers);
  const twice = collect(false, {extensions: [...extensions, new ClipExtension()]});
  expect(twice.drawn).toEqual(twice.layers);
  // The other two values cut each pixel, as the shared draw does.
  for (const clipByInstance of [undefined, false]) {
    const shared = collect(clipByInstance);
    expect(shared.drawn).toHaveLength(2);
    expect(shared.drawn[0]).not.toBe(shared.layers[0]);
  }
});

test('A full group compacts in draw order without changing old pick owners', () => {
  const batches = new MapPathBatches();
  const tiles = Array.from({length: 11}, (_, x) => makeTile(x));
  const shown = (tile: {index: {x: number}}) => [2, 6, 9].includes(tile.index.x);
  const [original] = batches.collect(tiles.slice(0, 8), () => true, isSameProps);
  const before = makeTile(20, 'before'), after = makeTile(21, 'after');
  const layers = [tiles[0], tiles[1], before, ...tiles.slice(2), after];
  const result = batches.collect(layers, shown, isSameProps);
  expect(result).toHaveLength(3);
  expect(result[0]).toBe(getPathDraw(before));
  expect(result[2]).toBe(getPathDraw(after));
  const compact = result[1];
  expect(compact.id).toBe(original.id);
  expect(compact.props._dataDiff).toBeNull();
  expect(getPathOwner(original, 4)?.layer).toBe(tiles[2]);
  expect(getPathOwner(compact, 0)?.layer).toBe(tiles[2]);
  expect(getPathOwner(compact, 3)?.layer).toBe(tiles[6]);
  expect(getPathOwner(compact, 5)?.layer).toBe(tiles[9]);
  expect(getPathOwner(compact, 6)).toBeNull();
  expect(batches.collect(layers, shown, isSameProps)[1]).toBe(compact);
  for (const layer of tiles) expect(getPathDraw(layer)).toBe(compact);
  // An earlier tile that returns takes new rows after the others. Disjoint tiles need no order.
  const [back] = batches.collect(tiles, t => [0, 2, 6].includes(t.index.x), isSameProps);
  expect(back.props._dataDiff?.(back.props.data, compact.props.data)).toEqual([{startRow: 6, endRow: 8}]);
  expect([0, 2, 4, 6].map(i => getPathOwner(back, i)?.layer ?? null))
    .toEqual([tiles[2], tiles[6], null, tiles[0]]);
  expect(getPathOwner(compact, 5)?.layer).toBe(tiles[9]);
});

test('A long pan keeps a bounded draw and can hide and show the entire group', () => {
  const batches = new MapPathBatches();
  const tiles = Array.from({length: 31}, (_, x) => makeTile(x));
  for (let step = 0; step <= 48; step++) {
    const x = Math.min(step, 48 - step);
    const result = batches.collect(tiles, t => t.index.x === x, isSameProps);
    expect(result).toHaveLength(1);
    const batch = [...batches.current.values()][0];
    expect(batch.slots.length).toBeLessThanOrEqual(8);
    const active = batch.slots.filter(s => s.visible);
    expect(active).toHaveLength(1);
    expect(getPathOwner(result[0], active[0].start)?.layer).toBe(tiles[x]);
  }
  const [hidden] = batches.collect(tiles, () => false, isSameProps);
  expect(hidden.props.visible).toBe(false);
  const [shown] = batches.collect(tiles, t => t.index.x === 30, isSameProps);
  expect(shown.props.visible).toBe(true);
  expect(getPathDraw(tiles[30])).toBe(shown);
});

test('Cached hidden tiles cannot move a visible style ahead of another pass', () => {
  const batches = new MapPathBatches();
  const hidden = makeTile(1), bridge = makeTile(2, 'bridge'), road = makeTile(3);
  const [old] = batches.collect([hidden, road], () => true, isSameProps);
  const layers = batches.collect([hidden, bridge, road], t => t.index.x !== 1, isSameProps);
  expect(layers).toHaveLength(2);
  expect(layers[0]).toBe(getPathDraw(bridge));
  expect(layers[1]).toBe(getPathDraw(road));
  expect(getPathOwner(layers[1], 0)).toBeNull();
  expect(getPathOwner(old, 0)?.layer).toBe(hidden);
  const separate = batches.collect([hidden, bridge, road], () => true, isSameProps);
  expect(separate).toEqual([getPathDraw(hidden), getPathDraw(bridge), getPathDraw(road)]);
  expect(separate[0].id).not.toBe(separate[2].id);
  expect(getPathOwner(separate[0], 0)?.layer).toBe(hidden);
  expect(getPathOwner(separate[2], 0)?.layer).toBe(road);
  expect(getPathOwner(layers[1], 2)?.layer).toBe(road);
  const off = batches.collect([hidden, bridge, road], () => false, isSameProps);
  expect(off.map(l => l.id)).toEqual(separate.map(l => l.id));
  expect(off.every(l => !l.props.visible)).toBe(true);
  const again = batches.collect([hidden, bridge, road], () => true, isSameProps);
  expect(again[2].props.data).toBe(separate[2].props.data);
  expect(getPathOwner(again[2], 0)?.layer).toBe(road);
  const [merged] = batches.collect([hidden, bridge, road], t => t.index.x !== 2, isSameProps);
  expect(getPathDraw(road)).toBe(merged);
  expect(getPathOwner(merged, 2)?.layer).toBe(road);
  expect(getPathOwner(separate[2], 0)?.layer).toBe(road);
});

test('An early vacancy takes a later tile in place and the other tile keeps its rows', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2), c = makeTile(3);
  const shown = () => true;
  const [original] = batches.collect([a, b], shown, isSameProps);
  const before = [...batches.current.values()][0];
  const [next] = batches.collect([b, c], shown, isSameProps);
  const after = [...batches.current.values()][0];
  expect(next.props._dataDiff?.(after.rows, before.rows)).toEqual([{startRow: 0, endRow: 2}]);
  expect(after.rows.slice(2)).toEqual(before.rows.slice(2));
  expect(after.rows[2]).toBe(before.rows[2]);
  expect(getPathOwner(next, 0)?.layer).toBe(c);
  expect(getPathOwner(next, 2)?.layer).toBe(b);
  expect(getPathOwner(original, 0)?.layer).toBe(a);
  expect(batches.collect([b, c], shown, isSameProps)[0]).toBe(next);
  const [reverse] = batches.collect([c, b], shown, isSameProps);
  expect(reverse).toBe(next);
});

test('Tiles with overlapping clip boxes keep the source draw order', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2);
  // The same box as tile 1, for example an overzoomed copy with its own id.
  const copy = makeTile(5).clone({coordinateOrigin: [32, 0, 0]});
  const shown = () => true;
  batches.collect([b, copy], shown, isSameProps);
  const [next] = batches.collect([a, b, copy], shown, isSameProps);
  expect(next.props._dataDiff).toBeNull();
  expect([0, 2, 4].map(i => getPathOwner(next, i)?.layer)).toEqual([a, b, copy]);
  // A tile after the overlapping pair can append.
  const d = makeTile(3);
  const [appended] = batches.collect([a, b, copy, d], shown, isSameProps);
  expect(appended.props._dataDiff?.(appended.props.data, next.props.data)).toEqual([{startRow: 6, endRow: 8}]);
});

function implicitTile(x: number, group = 'water') {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 0]];
  const hole = [[0.5, 0.25], [0.6, 0.25], [0.6, 0.4], [0.5, 0.25]];
  const data: Feature[] = [
    {type: 'Feature', properties: {x}, geometry: {type: 'Polygon', coordinates: [ring, hole]}},
    {type: 'Feature', properties: {x}, geometry: {type: 'MultiPolygon', coordinates: [[ring], [hole]]}}
  ];
  const props = {mapFill: true, filled: true, pickable: false, data};
  return makeTile(x, group, true).clone(props);
}

test('Implicit outlines share the fill rings, preserve holes and keep the original pick on eviction', () => {
  const batches = new MapPathBatches();
  const a = implicitTile(1), b = implicitTile(2), c = implicitTile(3);
  const shown = () => true;
  const group = batches.collect([a, b], shown, isSameProps);
  expect(group).toHaveLength(1);
  const [first] = group;
  const [batch] = batches.current.values();
  const shape = b.props.data[0].geometry;
  if (shape.type !== 'Polygon') throw new Error('Expected polygon');
  expect(batch.rows[2].geometry.coordinates).toBe(shape.coordinates);
  expect(batch.rows[3].geometry.coordinates).toHaveLength(2);
  // An outline keeps the tile geometry. The paint moves the box from the origin, at x = 0.
  expect(batch.rows[2].paint).toEqual([0, 64, 0, 1]);
  const [second] = batches.collect([b, c], shown, isSameProps);
  // Tile c takes the vacant range of tile a. Tile b keeps its rows.
  expect(getPathOwner(second, 0)?.object).toBe(c.props.data[0]);
  expect(getPathOwner(second, 2)?.object).toBe(b.props.data[0]);
  expect(getPathOwner(first, 0)?.object).toBe(a.props.data[0]);
  expect(getPathOwner(first, 3)?.object).toBe(b.props.data[1]);
});

test('An implicit outline has the rings that the fill draws', () => {
  const [first] = implicitTile(1).props.data;
  if (first.geometry.type !== 'Polygon') throw new Error('Expected polygon');
  const [ring, hole] = first.geometry.coordinates;
  const rings = [ring, ...Array.from({length: MAX_FILL_RINGS}, () => [...hole])];
  const data: Feature[] = [
    {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: rings}},
    {type: 'Feature', properties: {}, geometry: {type: 'MultiPolygon', coordinates: [[ring], rings]}}
  ];
  const batches = new MapPathBatches();
  batches.collect([implicitTile(1).clone({data})], () => true, isSameProps);
  const [batch] = batches.current.values();
  const kept = getFillRings(rings);
  expect(kept).toHaveLength(MAX_FILL_RINGS);
  expect(batch.rows.map(row => row.geometry.coordinates)).toEqual([kept, [ring, ...kept]]);
});

test('A visible intervening draw splits the outline batch. An explicit outline stays with its fill', () => {
  const batches = new MapPathBatches();
  const a = implicitTile(1), b = implicitTile(2);
  const explicit = implicitTile(3).clone({mapFill: false});
  const split = batches.collect([a, explicit, b], () => true, isSameProps);
  expect(split).toHaveLength(3);
  expect(split[1]).toBe(explicit);
  expect(getPathOwner(split[0], 0)?.layer).toBe(a);
  expect(getPathOwner(split[2], 0)?.layer).toBe(b);
  const [one] = batches.collect([a, explicit, b], t => t.index.x !== 3, isSameProps);
  expect(getPathOwner(one, 2)?.layer).toBe(b);
  const other = implicitTile(4, 'park');
  expect(batches.collect([other], () => true, isSameProps)[0]).toBe(other);
});

test('The shared outline draws on screen. The original tiles remain in pick order', () => {
  const batches = new MapPathBatches();
  const a = implicitTile(1).clone({pickable: true});
  const b = implicitTile(2).clone({pickable: true});
  const result = batches.collect([a, b], () => true, isSameProps);
  expect(result).toHaveLength(3);
  expect(result[0].props.pickable).toBe(false);
  expect(getPathDraw(a)).toBe(result[0]);
  expect(getPathDraw(b)).toBe(result[0]);
  expect(result[1].props.data).toBe(a.props.data);
  expect(result[2].props.data).toBe(b.props.data);
  expect(result[1].props).toMatchObject({mapFillPickOnly: true, pickable: true});
  expect(result[2].props).toMatchObject({mapFillPickOnly: true, pickable: true});
  const next = batches.collect([a, b], () => true, isSameProps);
  expect(next[1]).toBe(result[1]);
  expect(next[2]).toBe(result[2]);
});

test('An unchanged pan frame reuses the previous groups without comparing props again', () => {
  const batches = new MapPathBatches();
  const tiles = [makeTile(1), makeTile(2), makeTile(3)];
  let visible = new Set(tiles);
  const shown = (tile: {id: string}) => [...visible].some(layer => layer.props.tile.id === tile.id);
  let comparisons = 0;
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) => (comparisons++, isSameProps(a, b));
  const first = batches.collect(tiles, shown, same);
  expect(comparisons).toBeGreaterThan(0);

  // A new array with the same layers and the same visibility: no work and the same result.
  comparisons = 0;
  const again = batches.collect([...tiles], shown, same);
  expect(comparisons).toBe(0);
  expect(again).toBe(first);
  for (const tile of tiles) expect(getPathDraw(tile)).toBe(first[0]);

  // A visibility change recomputes the groups.
  visible = new Set([tiles[0], tiles[1]]);
  const hidden = batches.collect(tiles, shown, same);
  expect(comparisons).toBeGreaterThan(0);
  expect(hidden).not.toBe(first);
  expect(getPathOwner(hidden[0], 4)).toBeNull();

  // A new layer instance for a tile recomputes the groups.
  comparisons = 0;
  const replaced = [tiles[0], tiles[1], makeTile(3)];
  visible = new Set(replaced);
  const next = batches.collect(replaced, shown, same);
  expect(comparisons).toBeGreaterThan(0);
  expect(getPathOwner(next[0], 4)?.layer).toBe(replaced[2]);

  // A different comparison function recomputes the groups.
  comparisons = 0;
  batches.collect(replaced, shown, isSameProps);
  const other = batches.collect(replaced, shown, same);
  expect(comparisons).toBeGreaterThan(0);
  expect(other).toHaveLength(1);
});

test('A changed frame checks the eligibility of each layer instance only once', () => {
  const batches = new MapPathBatches();
  // Count the reads of the extension options. Only the eligibility check reads them
  // here: the layers share one extension array, so the prop comparison stops at identity.
  let reads = 0;
  const counted = new ZoomPaintExtension();
  const opts = counted.opts;
  Object.defineProperty(counted, 'opts', {configurable: true, get: () => (reads++, opts)});
  const withCount = [new TileClipExtension(), counted];
  const tiles = [1, 2, 3].map(x => makeTile(x).clone({extensions: withCount}));
  let visible = new Set(tiles);
  const shown = (tile: {id: string}) => [...visible].some(layer => layer.props.tile.id === tile.id);
  // Record the compared prop objects. A cached comparison object keeps its identity.
  let compared: unknown[] = [];
  const same = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (compared.push(a, b), isSameProps(a, b));
  const first = batches.collect(tiles, shown, same);
  const props = new Set(compared);
  expect(props.size).toBe(3);
  const once = reads;
  expect(once).toBeGreaterThan(0);
  expect(first).toHaveLength(1);

  visible = new Set([tiles[0], tiles[2]]);
  compared = [];
  const hidden = batches.collect(tiles, shown, same);
  expect(reads).toBe(once);
  expect(compared.length).toBeGreaterThan(0);
  for (const value of compared) expect(props.has(value)).toBe(true);
  expect(hidden).not.toBe(first);
  expect(hidden).toHaveLength(1);
  expect(getPathOwner(hidden[0], 0)?.layer).toBe(tiles[0]);
  expect(getPathOwner(hidden[0], 2)).toBeNull();
  expect(getPathOwner(hidden[0], 4)?.layer).toBe(tiles[2]);
  for (const tile of tiles) expect(getPathDraw(tile)).toBe(hidden[0]);

  // A new layer instance gets its own check. The other two stay cached.
  const replaced = [tiles[0], tiles[1], makeTile(3).clone({extensions: withCount})];
  visible = new Set(replaced);
  const next = batches.collect(replaced, shown, same);
  expect(reads).toBe(once + once / 3);
  expect(getPathOwner(next[0], 4)?.layer).toBe(replaced[2]);
});

test('A hidden tile with the props of an older style does not stop the batch of the shown tiles', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2);
  // A hidden tile keeps its sublayers. A style change since then gave the shown tiles new props.
  const stale = makeTile(3).clone({zoomPaint: {}});
  const result = batches.collect([a, b, stale], tile => tile.index.x !== 3, isSameProps);
  expect(result).toHaveLength(2);
  expect(result[0].id).toContain('-map-path-');
  expect(result[1]).toBe(stale);
  expect(getPathDraw(a)).toBe(result[0]);
  expect(getPathDraw(stale)).toBeUndefined();
  expect(getPathOwner(result[0], 2)?.layer).toBe(b);
  // A shown tile with different props still draws by itself.
  expect(batches.collect([a, b, stale], () => true, isSameProps)).toEqual([a, b, stale]);
});

type Drawn = {
  index: number; object: unknown; box: number[]; part: number; dash?: number[]; coordinates: unknown;
};

/**
 * What each returned layer draws, independent of the row order and of the batch origin:
 * for each owner tile its rows in source order, in absolute coordinates.
 */
function drawnTiles(layers: Layer[]) {
  return layers.map(layer => {
    const props = layer.props as Layer['props'] & {getPathTile?: unknown; coordinateOrigin: number[];
      modelMatrix: number[]; mapFill?: boolean};
    const rows = props.data as {geometry: {coordinates: unknown}; paint: number[]; dash?: number[]}[];
    if (typeof props.getPathTile !== 'function') return {id: layer.id, layer};
    const paintOf = props.getPathTile as (row: unknown) => number[];
    const [ox, oy] = props.coordinateOrigin, scale = props.modelMatrix[0];
    const tiles = new Map<string, Drawn[]>();
    rows.forEach((row, i) => {
      const owner = getPathOwner(layer, i);
      const paint = paintOf(row);
      // A row without an owner is a vacant or hidden range: it must not draw.
      if (!owner) {
        expect(paint[3]).toBe(0);
        return;
      }
      expect(paint[3]).toBe(1);
      const box = [ox + paint[1], oy + paint[2]];
      // A path is translated to the batch origin. An outline moves with the box offset.
      const [dx, dy] = props.mapFill ? box : [ox, oy];
      const place = (value: unknown): unknown => Array.isArray(value) && typeof value[0] === 'number'
        ? [value[0] * scale + dx, value[1] * -scale + dy, ...value.slice(2)] : (value as unknown[]).map(place);
      let list = tiles.get(owner.layer.id);
      if (!list) tiles.set(owner.layer.id, list = []);
      list.push({index: owner.index, object: owner.object, box, part: paint[0], dash: row.dash,
        coordinates: place(row.geometry.coordinates)});
    });
    for (const list of tiles.values()) expect(list.map(row => row.index)).toEqual(list.map((_, i) => i));
    return {id: layer.id, visible: props.visible, tiles: [...tiles].sort(([a], [b]) => a < b ? -1 : 1)};
  });
}

/** The rows of the unchanged tiles that the last update wrote. */
function rewrittenRows(batches: MapPathBatches, before: Map<string, unknown>, unchanged: Layer[]) {
  let count = 0;
  for (const [id, batch] of batches.current) {
    const ranges = batch.layer.props._dataDiff?.(batch.rows, []) ?? [{startRow: 0, endRow: batch.rows.length}];
    const old = before.get(id) as {rows: unknown[]} | undefined;
    for (const slot of batch.slots) {
      if (!slot.source || !unchanged.includes(slot.source)) continue;
      for (let row = slot.start; row < slot.end; row++) {
        if (ranges.some(r => row >= r.startRow && row < (r.endRow ?? Infinity)) || old?.rows[row] !== batch.rows[row]) count++;
      }
    }
  }
  return count;
}

const dashCalls = new Map<unknown, number>();
function countedDash(_: unknown, {data}: {data: unknown}) {
  dashCalls.set(data, (dashCalls.get(data) ?? 0) + 1);
  return [2, 1];
}

const changes: {name: string; before: number[]; after: number[]; changed?: number}[] = [
  {name: 'adds a tile at the end', before: [1, 2], after: [1, 2, 3]},
  {name: 'removes a tile', before: [1, 2, 3], after: [1, 3]},
  {name: 'adds a tile that sorts between two tiles', before: [1, 3], after: [1, 2, 3]},
  {name: 'adds a tile that sorts first', before: [2, 3], after: [1, 2, 3]},
  {name: 'changes the data of a tile', before: [1, 2, 3], after: [1, 2, 3], changed: 2}
];

for (const [kind, make] of [
  // A dash accessor runs once for each row that a tile writes.
  ['A path', (x: number) => makeTile(x, 'road', false, {getLineDash: countedDash})],
  ['An implicit outline', (x: number) => implicitTile(x)]
] as const) {
  for (const {name, before, after, changed} of changes) {
    test(`${kind} batch that ${name} draws the same rows as a new pack and rewrites no other tile`, () => {
      const tiles = new Map([1, 2, 3].map(x => [x, make(x)]));
      if (changed) {
        const data = (tiles.get(changed)!.props.data as Feature[]).slice(0, 1);
        tiles.set(-changed, tiles.get(changed)!.clone({data}));
      }
      const shown = () => true;
      const batches = new MapPathBatches();
      batches.collect(before.map(x => tiles.get(x)!), shown, isSameProps);
      const previous = new Map(batches.current);
      const input = after.map(x => tiles.get(x === changed ? -x : x)!);
      dashCalls.clear();
      const result = batches.collect(input, shown, isSameProps);
      const unchanged = input.filter(layer => before.some(x => tiles.get(x) === layer));
      expect(rewrittenRows(batches, previous, unchanged)).toBe(0);
      for (const layer of unchanged) expect(dashCalls.get(layer.props.data) ?? 0).toBe(0);
      const added = after.some(x => x === changed || !before.includes(x));
      if (kind === 'A path' && added) expect(dashCalls.size).toBeGreaterThan(0);
      const fresh = new MapPathBatches().collect(input, shown, isSameProps);
      expect(result.map(layer => layer.id)).toEqual(fresh.map(layer => layer.id));
      expect(drawnTiles(result)).toEqual(drawnTiles(fresh));
    });
  }
}

/** The rows of each visible tile of a batch, relative to the batch origin, in source order. */
function rowsByTile(batch: {rows: {geometry: {coordinates: unknown}; paint: number[]}[];
  slots: {start: number; end: number; source: Layer | null; visible: boolean}[]}) {
  return batch.slots.filter(slot => slot.source && slot.visible)
    .map(slot => ({id: slot.source!.id, rows: batch.rows.slice(slot.start, slot.end)
      .map(row => ({coordinates: row.geometry.coordinates, paint: row.paint}))}))
    .sort((a, b) => a.id < b.id ? -1 : 1);
}

for (const [kind, make] of [
  ['A path', (x: number) => makeTile(x)],
  ['An implicit outline', (x: number) => implicitTile(x)]
] as const) {
  test(`${kind} batch takes its origin from the visible tiles only, as a new pack does`, () => {
    // The origin changes the float32 rounding of the projected positions. A batch that keeps
    // the origin of an earlier frame can draw pixels that differ from a new pack.
    const tiles = new Map([1, 2, 3, 16, 17].map(x => [x, make(x)]));
    const input = (xs: number[]) => xs.map(x => tiles.get(x)!);
    const pack = (xs: number[]) => {
      const fresh = new MapPathBatches();
      fresh.collect(input(xs), () => true, isSameProps);
      return [...fresh.current.values()][0];
    };
    const batches = new MapPathBatches();
    batches.collect(input([2, 3]), () => true, isSameProps);
    const [before] = batches.current.values();
    // Tile 1 sorts first and changes the first tile. The origin and the rows of tiles 2 and 3 stay.
    batches.collect(input([1, 2, 3]), () => true, isSameProps);
    const [after] = batches.current.values();
    expect(after.origin).toEqual(pack([1, 2, 3]).origin);
    expect(after.rows.slice(0, 4)).toEqual(before.rows.slice(0, 4));
    expect(after.rows[0]).toBe(before.rows[0]);
    expect(rowsByTile(after)).toEqual(rowsByTile(pack([1, 2, 3])));
    // Hide tile 1. The tiles of the next block of 16 tiles come into view.
    batches.collect(input([1, 2, 3, 16, 17]), t => t.index.x !== 1, isSameProps);
    batches.collect(input([1, 3, 16, 17]), t => t.index.x !== 1, isSameProps);
    expect([...batches.current.values()][0].origin).toEqual(pack([3, 16, 17]).origin);
    // Tiles 2 and 3 go out of view. The batch moves to the origin of the next block.
    batches.collect(input([1, 16, 17]), t => t.index.x !== 1, isSameProps);
    const [moved] = batches.current.values();
    expect(moved.origin).toEqual([512, 0, 0]);
    expect(rowsByTile(moved)).toEqual(rowsByTile(pack([16, 17])));
  });
}
