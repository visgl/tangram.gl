// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Matrix4} from '@math.gl/core/matrix';
import type {Feature} from 'geojson';
import {expect, test} from 'vitest';
import {GeoJsonLayer} from '@deck.gl/layers';
import {ClipExtension} from '@deck.gl/extensions';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';
import {isSameProps} from '../src/globe-layers';
import {MapPathBatches, getPathDraw, getPathOwner} from '../src/map-path-batches';

const paint = {};
const extensions = [new ClipExtension(),new ZoomPaintExtension()];

function makeTile(x: number, group = 'road', single = false) {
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
    styleLayerIndex: 4, data, extensions, zoomPaint: paint, stroked: true, filled: false, matchLineGroup: false,
    clipBounds: [0, 0, 1, 1], drawsLineStrings: true, pickable: true,
    modelMatrix: new Matrix4().scale([32, -32, 1]),
    getLineColor: [0, 0, 0, 0] as [number, number, number, number],
    coordinateSystem: 'cartesian' as const, coordinateOrigin: [32 * x, 0, 0] as [number, number, number]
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
  expect(batch.rows[3].geometry.coordinates).toEqual([[[1,0],[2,1]]]);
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

/** A tile of a solid line group: `paint` names the members, and tiles with one name share paint. */
const groupPaints = new Map<string, object>();
function makeGroupTile(x: number, paint: 'both' | 'secondary') {
  const tile = makeTile(x).clone({matchLineGroup: true});
  if (paint === 'both') return tile;
  if (!groupPaints.has(paint)) groupPaints.set(paint, {});
  return tile.clone({styleLayerIds: ['road-secondary'], styleLayerParts: null, zoomPaint: groupPaints.get(paint)});
}

test('line groups with the same last style draw each visible paint in its own part', () => {
  const batches = new MapPathBatches();
  const first = makeGroupTile(1, 'both');
  const middle = makeTile(2).clone({
    matchLineGroup: true, styleLayerIds: ['road-secondary'], styleLayerParts: null, zoomPaint: {}
  });
  const last = makeGroupTile(3, 'both');
  const paths = [first, middle, last];
  const [shared] = batches.collect(paths, tile => tile.index.x !== 2, isSameProps);
  expect(getPathDraw(last)).toBe(shared);
  expect(getPathOwner(shared, 2)).toBeNull();
  expect(getPathOwner(shared, 4)?.object).toBe(last.props.data[0]);

  // The tiles do not overlap. The two tiles with the same paint stay in one draw.
  const draws = batches.collect(paths, () => true, isSameProps);
  expect(draws).toHaveLength(2);
  expect(draws[0].id).toBe(shared.id);
  expect(draws[0].props).toHaveProperty('zoomPaint', first.props.zoomPaint);
  expect(getPathOwner(draws[0], 0)?.object).toBe(first.props.data[0]);
  expect(getPathOwner(draws[0], 2)).toBeNull();
  expect(getPathOwner(draws[0], 4)?.object).toBe(last.props.data[0]);
  expect(draws[1].props).toHaveProperty('zoomPaint', middle.props.zoomPaint);
  expect(getPathOwner(draws[1], 0)?.object).toBe(middle.props.data[0]);
  expect(getPathDraw(last)).toBe(draws[0]);
});

test('a tile that arrives between tiles of another paint does not move rows of other draws', () => {
  const batches = new MapPathBatches();
  const shown = () => true;
  const a1 = makeGroupTile(1, 'both');
  const b2 = makeGroupTile(2, 'secondary');
  const a3 = makeGroupTile(3, 'both');
  const b4 = makeGroupTile(4, 'secondary');
  const before = batches.collect([a1, b2, b4], shown, isSameProps);
  expect(before).toHaveLength(2);
  const [both, secondary] = before;

  const after = batches.collect([a1, b2, a3, b4], shown, isSameProps);
  expect(after).toHaveLength(2);
  expect(after[0].id).toBe(both.id);
  // The other paint keeps its draw instance, and the arrival appends only its own rows.
  expect(after[1]).toBe(secondary);
  expect(after[0].props._dataDiff?.(after[0].props.data, both.props.data)).toEqual([{startRow: 2, endRow: 4}]);
  expect(getPathOwner(after[0], 2)?.layer).toBe(a3);
  expect(batches.current.size).toBe(2);
});

test('a line group draw keeps its id for the members that it showed last', () => {
  const batches = new MapPathBatches();
  const shown = () => true;
  const b2 = makeGroupTile(2, 'secondary');
  const [only] = batches.collect([b2], shown, isSameProps);
  // An earlier tile with other members arrives. The existing draw keeps its id and rows.
  const a1 = makeGroupTile(1, 'both');
  const draws = batches.collect([a1, b2], shown, isSameProps);
  expect(draws).toHaveLength(2);
  expect(draws[1]).toBe(only);
  expect(draws[0].id).not.toBe(only.id);

  // All tiles change their members, as at a zoom step: one draw with the first id.
  const stepPaint = {};
  const zoomed = [1, 2].map(x => makeGroupTile(x, 'both').clone({
    styleLayerIds: ['road-third', 'road-secondary'], zoomPaint: stepPaint
  }));
  const [step] = batches.collect(zoomed, shown, isSameProps);
  expect(batches.collect(zoomed, shown, isSameProps)).toEqual([step]);
  expect(step.id).toBe(only.id);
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
  expect(after.rows[2].geometry.coordinates).toEqual([[3, 0], [3.5, 0.5]]);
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
  const [back] = batches.collect(tiles, t => [0, 2, 6].includes(t.index.x), isSameProps);
  expect(back.props._dataDiff).toBeNull();
  expect([0, 2, 4].map(i => getPathOwner(back, i)?.layer)).toEqual([tiles[0], tiles[2], tiles[6]]);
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

test('An early vacancy cannot move a later visible tile before its neighbour', () => {
  const batches = new MapPathBatches();
  const a = makeTile(1), b = makeTile(2), c = makeTile(3);
  const shown = () => true;
  const [original] = batches.collect([a, b], shown, isSameProps);
  const [next] = batches.collect([b, c], shown, isSameProps);
  expect(next.props._dataDiff).toBeNull();
  expect(getPathOwner(next, 0)?.layer).toBe(b);
  expect(getPathOwner(next, 2)?.layer).toBe(c);
  expect(getPathOwner(original, 0)?.layer).toBe(a);
  expect(batches.collect([b, c], shown, isSameProps)[0]).toBe(next);
  const [reverse] = batches.collect([c, b], shown, isSameProps);
  expect(getPathOwner(reverse, 0)?.layer).toBe(c);
  expect(getPathOwner(reverse, 2)?.layer).toBe(b);
  expect(getPathOwner(next, 0)?.layer).toBe(b);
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
  expect(batch.rows[2].paint).toEqual([0, 32, 0, 1]);
  const [second] = batches.collect([b, c], shown, isSameProps);
  expect(getPathOwner(second, 0)?.object).toBe(b.props.data[0]);
  expect(getPathOwner(second, 2)?.layer).toBe(c);
  expect(getPathOwner(first, 0)?.object).toBe(a.props.data[0]);
  expect(getPathOwner(first, 3)?.object).toBe(b.props.data[1]);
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
  const withCount = [new ClipExtension(), counted];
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
