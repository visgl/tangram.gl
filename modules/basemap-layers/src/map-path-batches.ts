// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerExtension} from '@deck.gl/core';
import type {ClipExtensionProps} from '@deck.gl/extensions';
import type {Feature, LineString, MultiLineString, Position} from 'geojson';
import {getFillRings} from './fill-rings';
import {PATH_TILE_LIMIT, pathRangeClip} from './path-range-clip';

type Line = Feature<LineString | MultiLineString>;
type Row = Line & {slot: number; paint: number[]; dash?: number[]};
type Tile = {id: string; index: {x: number; y: number; z: number}};
type Input = Layer<{
  data: Line[];
  tile: Tile;
  styleLayerIds: string[];
  styleLayerIndex: number;
  styleLayerParts?: Uint16Array;
  zoomPaint: object;
  getLineDash?: number[] | ((feature: Line, info: {index: number; data: Line[]; target: number[]}) => number[]);
  clipBounds: number[];
  stroked: boolean;
  filled: boolean;
  mapFill?: boolean;
  drawsLineStrings: boolean;
  getLineWidth: unknown;
  getLineColor: unknown;
  getBlur: unknown;
  zoomPaintBucket?: number;
  modelMatrix: number[];
  coordinateOrigin: [number, number, number];
}>;
type Slot = {start: number; end: number; source: Input | null; visible: boolean};
type Batch = {
  origin: [number, number, number];
  rows: Row[];
  slots: Slot[];
  layer: Layer;
  hidden: number;
};

function getExtensionName(e: LayerExtension): string {
  return 'extensionName' in e.constructor ? String(e.constructor.extensionName) : '';
}
const allowed = new Set(['ClipExtension', 'LineShapeExtension', 'LineRoundLimitExtension',
  'LineBlurExtension', 'LineDashExtension', 'ZoomPaintExtension']);
const invisible = [0, 0, 0, 0];
const getRowDash = (row: Row) => row.dash;

// The style layers of fills that draw the outlines of several tiles together. #397 measured a shorter
// frame for these ids. The other fills keep one outline for each tile. A fill that draws an
// outline with an explicit color never gets `mapFill`.
const outlineStyles = new Set(['landuse_pitch', 'landuse_school', 'water']);
const getTileLimit = (layer: Input) => layer.props.mapFill ? 16 : PATH_TILE_LIMIT;

/** Use the rings that the persistent fill draws. Do not connect holes or adjacent polygons. */
function createOutlineRows(features: Feature[]): Line[] | null {
  const lines: Line[] = [];
  for (const feature of features) {
    const g = feature.geometry;
    if (g?.type !== 'Polygon' && g?.type !== 'MultiPolygon') return null;
    const coordinates = g.type === 'Polygon' ? getFillRings(g.coordinates) : g.coordinates.flatMap(getFillRings);
    lines.push({type: 'Feature', properties: feature.properties, geometry: {type: 'MultiLineString', coordinates}});
  }
  return lines;
}

// Layer props are immutable for each instance, and the extensions keep their options.
// Check each layer and build its comparison props once, not on each changed frame.
const eligibility = new WeakMap<Layer, boolean>();
const comparisons = new WeakMap<Layer, Record<string, unknown>>();

function isEligibleLayer(layer: Layer): layer is Input {
  let result = eligibility.get(layer);
  if (result === undefined) eligibility.set(layer, result = checkLayerEligibility(layer));
  return result;
}

/**
 * Only flat, untranslated lines and implicit fill outlines with layer-constant zoom paint. The clip
 * of a shared draw tests each pixel, so a layer with `clipByInstance` keeps its own draw.
 */
function checkLayerEligibility(layer: Layer): boolean {
  const p = layer.props as Partial<Input['props'] & ClipExtensionProps>;
  return Boolean(p.tile && !p.wrapLongitude && p.styleLayerIds && p.stroked && p.drawsLineStrings &&
    !p.clipByInstance &&
    (!p.filled || (p.mapFill && p.styleLayerIds.length === 1 && outlineStyles.has(p.styleLayerIds[0]))) &&
    p.coordinateSystem === 'cartesian' && p.modelMatrix?.[0] && p.modelMatrix[5] === -p.modelMatrix[0] &&
    p.coordinateOrigin && String(p.clipBounds) === '0,0,1,1' && (p.zoomPaint || p.mapFill) &&
    p.zoomPaintBucket == null && typeof p.getLineWidth !== 'function' &&
    typeof p.getLineColor !== 'function' && typeof p.getBlur !== 'function' &&
    p.extensions?.filter(e => getExtensionName(e) === 'ClipExtension').length === 1 &&
    ((p.mapFill && !p.zoomPaint && p.extensions.length === 1) || p.extensions.some(e => getExtensionName(e) === 'ZoomPaintExtension' &&
      !(e.opts && typeof e.opts === 'object' && 'composite' in e.opts && e.opts.composite))) &&
    p.extensions.every(e => allowed.has(getExtensionName(e)) && !(e.opts && typeof e.opts === 'object' && 'offset' in e.opts && e.opts.offset)) &&
    Array.isArray(p.data) && p.data.length && !p.transitions);
}

function getComparableProps(layer: Input): Record<string, unknown> {
  let shared = comparisons.get(layer);
  if (!shared) {
    const {id, tile, data, coordinateOrigin, styleLayerParts, zoomPaintGeneration, ...rest} =
      layer.props as Input['props'] & {zoomPaintGeneration?: unknown};
    comparisons.set(layer, shared = rest);
  }
  return shared;
}

function translateGeometry(geometry: Line['geometry'], dx: number, dy: number): Line['geometry'] {
  const shift = ([x, y, ...rest]: Position) => [x + dx, y + dy, ...rest];
  return geometry.type === 'LineString'
    ? {type: 'LineString', coordinates: geometry.coordinates.map(shift)}
    : {type: 'MultiLineString', coordinates: geometry.coordinates.map(line => line.map(shift))};
}

function writeRows(rows: Row[], start: number, source: Input, data: Line[], origin: number[], slot: number) {
  const {coordinateOrigin, modelMatrix, styleLayerParts, getLineDash} = source.props;
  const offsetX = coordinateOrigin[0] - origin[0], offsetY = coordinateOrigin[1] - origin[1];
  const dx = (coordinateOrigin[0] - origin[0]) / modelMatrix[0];
  const dy = (coordinateOrigin[1] - origin[1]) / modelMatrix[5];
  for (let i = 0; i < data.length; i++) {
    const item = data[i];
    const geometry = !source.props.mapFill && (dx || dy) ? translateGeometry(item.geometry, dx, dy) : item.geometry;
    rows[start + i] = {type: 'Feature', properties: {}, geometry, slot, paint: [styleLayerParts?.[i] ?? 0, offsetX, offsetY, 1],
      dash: typeof getLineDash === 'function' ? getLineDash(item, {index: i, data, target: []}) : undefined};
  }
}

/** Keep polygon strokes in tile space. Use the shared clip shader with a zero offset. */
const strokeDraws = new WeakMap<Layer, Layer>();
function getSingleStroke(layer: Input): Layer | null {
  const prior = strokeDraws.get(layer);
  if (prior) return prior;
  const p = layer.props;
  const features: Feature[] = p.data;
  if (p.styleLayerIds.length !== 1 || p.styleLayerParts || !('getStylePart' in p) ||
    p.getStylePart !== 0 || !features.every(f =>
      f.geometry?.type === 'Polygon' || f.geometry?.type === 'MultiPolygon')) return null;
  const template: Layer = layer;
  const props = {
    extensions: p.extensions.map(e => getExtensionName(e) === 'ClipExtension' ? pathRangeClip : e),
    getPathTile: [0, 0, 0, 1]
  };
  const one = template.clone(props);
  strokeDraws.set(layer, one);
  return one;
}

// A tile can return from the cache with a different parent instance. Keep the
// pass restriction on the published layer, independent of the live draw map.
const pickTiles = new WeakMap<Layer, Layer>();

function pickTile(layer: Layer): Layer {
  const previous = pickTiles.get(layer);
  if (previous) return previous;
  const props = {id: layer.id + '-pick', mapFillPickOnly: true};
  const pick: Layer = layer.clone(props);
  pickTiles.set(layer, pick);
  return pick;
}

const draws = new WeakMap<Layer, Layer>();

/** The tile cache asks its original layers whether the shared draw has loaded. */
export function getPathDraw(source: Layer) {
  return draws.get(source);
}

const owners = new WeakMap<Layer, Slot[]>();

/** Recover the input GeoJSON object and the source index used by the tile picking code. */
export function getPathOwner(layer: Layer | null, index: number) {
  const slot = layer && owners.get(layer)?.find(s => s.visible && index >= s.start && index < s.end);
  if (!slot?.source) return null;
  const local = index - slot.start;
  return {layer: slot.source, index: local, object: slot.source.props.data[local]};
}

// A closed line can need extra vertices. Keep each path boundary in place, including
// the individual lines of a MultiLineString. The geometry can then change independently.
function isClosedLine(points: Position[]) {
  const first = points[0], last = points[points.length - 1];
  return Boolean(first && last && first[0] === last[0] && first[1] === last[1] &&
    (first[2] ?? 0) === (last[2] ?? 0));
}

function isSameLineLayout(a: Position[], b: Position[]) {
  return a.length === b.length && isClosedLine(a) === isClosedLine(b);
}

function isSameShape(a: Line['geometry'], b: Line['geometry']) {
  if (a.type === 'LineString') return b.type === 'LineString' && isSameLineLayout(a.coordinates, b.coordinates);
  return b.type === 'MultiLineString' && a.coordinates.length === b.coordinates.length &&
    a.coordinates.every((line, i) => isSameLineLayout(line, b.coordinates[i]));
}

function canFillSlot(rows: Row[], slot: Slot, data: Line[]) {
  return !slot.source && slot.end - slot.start === data.length &&
    data.every((line, i) => isSameShape(rows[slot.start + i].geometry, line.geometry));
}

// Give back the old feature coordinates. An invisible placeholder preserves the row,
// line and vertex counts required by partial updates. Share equal shapes in this slot.
function clearSlot(rows: Row[], range: Slot, slot: number) {
  const empty = new Map<number, Row & {geometry: LineString}>();
  const zero = [0, 0], end = [1, 0];
  const blank = <G extends Line['geometry']>(geometry: G): Row & {geometry: G} => ({
    type: 'Feature', properties: {}, geometry, slot, paint: invisible, dash: [0, 0]
  });
  const line = (points: Position[]) => {
    const loop = isClosedLine(points);
    const key = 2 * points.length + Number(loop);
    let row = empty.get(key);
    if (!row) {
      const coordinates = new Array<Position>(points.length).fill(zero);
      if (!loop && points.length) coordinates[points.length - 1] = end;
      row = blank({type: 'LineString', coordinates});
      empty.set(key, row);
    }
    return row;
  };
  for (let i = range.start; i < range.end; i++) {
    const g = rows[i].geometry;
    rows[i] = g.type === 'LineString' ? line(g.coordinates) :
      blank({type: 'MultiLineString', coordinates: g.coordinates.map(points =>
        line(points).geometry.coordinates)});
  }
}

// Keep the retained accessors outside makeBatch. Its local scope includes the prior
// batch and the pending tile layers. A long-lived accessor must not retain that chain.
function createTileAccessor(hidden: number) {
  return (row: Row) => hidden & (1 << row.slot) ? invisible : row.paint;
}

function createRangesAccessor(ranges: {startRow: number; endRow: number}[]) {
  return () => ranges;
}

/** Refill a vacant slot with the same layout or append rows without moving the other slots. */
function makeBatch(id: string, group: Input[], previous: Batch | undefined,
  shown: (tile: Tile) => boolean, origin: [number, number, number]): Batch | null {
  const pending = new Set(group);
  const slots = (previous?.slots ?? []).map(old => {
    const source = old.source && pending.delete(old.source) ? old.source : null;
    return {start: old.start, end: old.end, source, visible: Boolean(source && shown(source.props.tile))};
  });
  if (previous && pending.size === group.length) return makeBatch(id, group, undefined, shown, origin);
  if (previous && !pending.size && slots.every((s,i) =>
    s.visible === previous.slots[i].visible && s.source === previous.slots[i].source)) return previous;
  const sample = group.find(l => shown(l.props.tile)) ?? group[0];
  const changed = new Set<number>();
  const retired = slots.some((s, i) => !s.source && previous?.slots[i].source);
  const rows = previous ? (pending.size || retired ? previous.rows.slice() : previous.rows) : [];
  for (const source of pending) {
    const data = source.props.mapFill ? createOutlineRows(source.props.data) : source.props.data;
    if (!data || !data.every(f => f.geometry?.type === 'LineString' || f.geometry?.type === 'MultiLineString')) return null;
    const free = slots.findIndex(slot => canFillSlot(rows, slot, data));
    if (free < 0 && slots.length === getTileLimit(source)) return null;
    const index = free < 0 ? slots.length : free;
    const start = free < 0 ? rows.length : slots[index].start;
    writeRows(rows, start, source, data, origin, index);
    slots[index] = {source, start, end: start + data.length, visible: shown(source.props.tile)};
    changed.add(index);
  }
  const ranges: {startRow: number; endRow: number}[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot.source && previous?.slots[i].source) {
      clearSlot(rows, slot, i);
      changed.add(i);
    }
    if (!changed.has(i)) continue;
    const last = ranges[ranges.length - 1];
    if (last?.endRow === slot.start) last.endRow = slot.end;
    else ranges.push({startRow: slot.start, endRow: slot.end});
  }
  if (rows.length >= 0xffffff) return null;
  const active = slots.some(slot => slot.visible);
  // The whole layer can be hidden without touching a single attribute. For a partial
  // visibility change, refresh the paint attribute but keep the geometry offsets.
  const hidden = !active && previous ? previous.hidden :
    slots.reduce((bits,slot,i)=> slot.visible ? bits : bits | (1 << i), 0);
  const template: Layer = sample;
  const nextProps = {
    id, data: rows, tile: undefined, coordinateOrigin: origin,
    // A batched outline draws the screen only. Pick the original fill and edge together.
    ...(sample.props.mapFill ? {pickable: false} : {}),
    visible: sample.props.visible && active,
    extensions: sample.props.extensions.map(e => getExtensionName(e) === 'ClipExtension' ? pathRangeClip : e),
    getPathTile: createTileAccessor(hidden),
    updateTriggers: {...sample.props.updateTriggers,
      getPathTile: hidden},
    getStylePart: 0,
    ...(typeof sample.props.getLineDash === 'function' ? {getLineDash: getRowDash} : {}),
    _dataDiff: previous && ranges.length ? createRangesAccessor(ranges) : null
  };
  const layer = template.clone(nextProps);
  owners.set(layer, slots);
  return {origin, rows, slots, layer, hidden};
}

/** Whether the clip boxes of two tiles of one group share a fragment. */
function areTilesOverlapping(a: Input, b: Input) {
  // The sources of a group have the same model matrix, so their boxes have the same size.
  // The box of a tile moves with its coordinate origin.
  const {modelMatrix} = a.props;
  const [ax, ay] = a.props.coordinateOrigin, [bx, by] = b.props.coordinateOrigin;
  return Math.abs(ax - bx) < Math.abs(modelMatrix[0]) && Math.abs(ay - by) < Math.abs(modelMatrix[5]);
}

/**
 * Keep the row ranges in place when the visible tiles are the same set. The half-open clip
 * boxes of different tiles of one zoom share no fragment, so their rows can draw in any
 * order, as the ranges of a persistent fill do. Only tiles whose boxes overlap must keep
 * the source draw order.
 */
function isInDrawOrder(batch: Batch, visible: Input[]) {
  const order = new Map(visible.map((layer, i) => [layer, i]));
  const drawn: {source: Input; position: number}[] = [];
  for (const {source, visible: shown} of batch.slots) {
    if (!shown) continue;
    const position = source ? order.get(source) : undefined;
    if (!source || position === undefined) return false;
    for (const earlier of drawn) {
      if (earlier.position > position && areTilesOverlapping(earlier.source, source)) return false;
    }
    drawn.push({source, position});
  }
  return drawn.length === visible.length;
}

/**
 * The width of the square block of tiles that holds the origin of a batch. A batch holds at most
 * 16 tiles. A larger block changes the origin less often, but adds to the float32 offsets.
 */
const ORIGIN_BLOCK = 16;

/**
 * The origin of a batch, from the set of visible tiles only. The order of the tiles and the
 * earlier frames have no effect. The origin changes the float32 rounding of the projected
 * positions, so a batch that keeps an origin from an earlier frame can draw pixels that differ
 * from a new pack by one level. The origin is the corner of the block of tiles that holds the
 * lowest tile corner, so most changes of the visible set keep it.
 */
function getBatchOrigin(visible: Input[]): [number, number, number] {
  const {modelMatrix} = visible[0].props;
  const width = Math.abs(modelMatrix[0]) * ORIGIN_BLOCK, height = Math.abs(modelMatrix[5]) * ORIGIN_BLOCK;
  let x = Infinity, y = Infinity, z = Infinity;
  for (const {props: {coordinateOrigin}} of visible) {
    x = Math.min(x, coordinateOrigin[0]);
    y = Math.min(y, coordinateOrigin[1]);
    z = Math.min(z, coordinateOrigin[2] ?? 0);
  }
  return [Math.floor(x / width) * width, Math.floor(y / height) * height, z];
}

function packGroup(id: string, group: Input[], visible: Input[], previous: Batch | undefined,
  shown: (tile: Tile) => boolean) {
  const limit = getTileLimit(group[0]);
  if (visible.length > limit) return null;
  // A hidden batch keeps its origin. A new visible set can need a new origin and a new layout.
  const origin = visible.length ? getBatchOrigin(visible) : previous?.origin ?? getBatchOrigin([group[0]]);
  if (previous && String(previous.origin) !== String(origin)) previous = undefined;
  if (group.length <= limit) {
    const batch = makeBatch(id, group, previous, shown, origin);
    if (batch && isInDrawOrder(batch, visible)) return batch;
    // A new tile can exhaust the slot budget, or follow an overlapping tile that draws after it.
    return previous ? makeBatch(id, group, undefined, shown, origin) : null;
  }
  const keep = new Set(previous?.slots.map(slot => slot.source));
  for (const layer of visible) keep.add(layer);
  const resident = group.filter(layer => keep.has(layer));
  if (resident.length && resident.length <= limit) {
    const batch = makeBatch(id, resident, previous, shown, origin);
    // Overlapping tiles can return to the viewport in a different order.
    if (batch && isInDrawOrder(batch, visible)) return batch;
  }
  // Start a fresh layout in the original draw order. Keep one hidden representative
  // when all tiles are hidden, so the tile cache can still check the draw's load state.
  return makeBatch(id, visible.length ? visible : [group[0]], undefined, shown, origin);
}

/** Split a style at intervening visible passes. Keep hidden tiles in the cache. */
function getConsecutiveRuns(group: Input[], positions: Map<Layer, number>, starts: WeakSet<Layer>) {
  // A hidden zoom level must not merge its runs and recreate their models on return.
  const hidden = !group.some(layer => positions.has(layer));
  const runs: Input[][] = [];
  let last: number | undefined;
  let run: Input[] = [];
  for (const layer of group) {
    const position = positions.get(layer);
    const split = hidden ? starts.has(layer) :
      position !== undefined && last !== undefined && position !== last + 1;
    if (split && run.length) {
      runs.push(run);
      run = [];
      starts.add(layer);
    } else {
      starts.delete(layer);
    }
    if (position !== undefined) last = position;
    run.push(layer);
  }
  runs.push(run);
  return runs;
}

/** Combine only consecutive visible passes at the first visible position. */
export class MapPathBatches {
  current = new Map<string, Batch>();
  private readonly runStarts = new WeakSet<Layer>();
  private last: {layers: Layer[]; visible: boolean[]; same: unknown; result: Layer[]} | null = null;

  collect(layers: Layer[], shown: (tile: Tile) => boolean,
    same: (a: Record<string, unknown>, b: Record<string, unknown>) => boolean): Layer[] {
    // A pan frame often has the same layer instances and the same visible tiles.
    // Layer props are immutable, so the previous groups and draws still apply.
    const visible = layers.map(layer => {
      const tile = (layer.props as {tile?: Tile}).tile;
      return !tile || shown(tile);
    });
    const last = this.last;
    if (last && last.same === same && last.layers.length === layers.length &&
      layers.every((layer, i) => layer === last.layers[i] && visible[i] === last.visible[i])) {
      return last.result;
    }
    const result = this.group(layers, visible, shown, same);
    this.last = {layers: layers.slice(), visible, same, result};
    return result;
  }

  private group(layers: Layer[], visible: boolean[], shown: (tile: Tile) => boolean,
    same: (a: Record<string, unknown>, b: Record<string, unknown>) => boolean): Layer[] {
    // Start with the first tile. Switching between two shader layouts as tiles
    // arrive compiles extra WebGL programs for each style.
    const replacements = new Map<Layer, Layer | null>();
    const candidates = new Map<string, Input[]>();
    const positions = new Map<Layer, number>();
    for (const [i, layer] of layers.entries()) {
      if (visible[i]) positions.set(layer, positions.size);
      draws.delete(layer);
      if (!isEligibleLayer(layer)) continue;
      const stroke = layer.props.mapFill ? null : getSingleStroke(layer);
      if (stroke) {
        draws.set(layer, stroke);
        replacements.set(layer, stroke);
        continue;
      }
      const p = layer.props;
      const token = '-' + p.tile.id + '-';
      if (!layer.id.includes(token)) continue;
      const key = layer.id.replace(token, (p.mapFill ? '-map-outline-' : '-map-path-') + p.tile.index.z + '-');
      let list = candidates.get(key);
      if (!list) candidates.set(key, list = []);
      list.push(layer);
    }
    const next = new Map<string, Batch>();
    for (const [key, candidate] of candidates) {
      // A hidden tile keeps its sublayers until it is shown again, also after a style change.
      // Compare with a visible tile, and leave out the hidden tiles with older props.
      const reference = candidate.find(l => positions.has(l)) ?? candidate[0];
      const shared = getComparableProps(reference);
      const matches = (l: Input) => l.props.zoomPaint === reference.props.zoomPaint && same(shared, getComparableProps(l));
      if (candidate.some(l => positions.has(l) && !matches(l))) continue;
      const group = candidate.filter(matches);
      const limit = getTileLimit(group[0]);
      if (group.length > limit && group.filter(l => positions.has(l)).length > limit) continue;
      const runs = getConsecutiveRuns(group, positions, this.runStarts);
      for (const [index, run] of runs.entries()) {
        // Keep the batched shader and an independent owner map even for a one-tile run.
        const id = index ? key + '-run-' + index : key;
        const visible = run.filter(layer => positions.has(layer));
        const first = visible[0] ?? run[0];
        const batch = packGroup(id, run, visible, this.current.get(id), shown);
        if (!batch) continue;
        next.set(id, batch);
        for (const layer of run) {
          draws.set(layer, batch.layer);
          replacements.set(layer, layer === first ? batch.layer : null);
        }
      }
    }
    // Retired layers can stay alive for outstanding picks. Their loading delegates
    // are only useful while they participate in the current draw.
    for (const [key, batch] of this.current) {
      if (next.get(key) === batch) continue;
      for (const {source} of batch.slots) {
        if (source && draws.get(source) === batch.layer) draws.delete(source);
      }
    }
    this.current = next;
    return layers.flatMap(layer => {
      if (!replacements.has(layer)) return layer;
      const replacement = replacements.get(layer);
      if (layer.props.pickable && (layer.props as Partial<Input['props']>).mapFill) {
        const pick = pickTile(layer);
        return replacement ? [replacement, pick] : [pick];
      }
      return replacement ?? [];
    });
  }
}
