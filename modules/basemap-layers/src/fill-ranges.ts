// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Buffer, type Device} from '@luma.gl/core';
import {getSharpFeature} from './fill-corners';
import {
  flattenFillPolygons,
  getFillPolygonData,
  setFillTriangles,
  triangulateFillPolygons
} from './fill-triangles';

type Color = readonly number[];
type FillFeature = {geometry?: {type: string; coordinates: number[][][] | number[][][][]}};
type ColorAccessor = Color | ((feature: FillFeature, info: {index: number; data: FillFeature[]; target: number[]}) => Color);

/** The rows that belong to one tile of one fill style. */
export type FillTile = {
  tile: {id: string; index: {x: number; y: number; z: number}};
  data: FillFeature[];
  color: ColorAccessor;
  nextColor?: ColorAccessor;
  visible: boolean;
  version: object;
};

type Span = {start: number; size: number};

/** First fit in address order. No operation moves a live range. */
export class FillAllocator {
  private holes: Span[] = [];
  end = 0;

  /** Reserve a continuous range, reusing a hole before extending the buffer. */
  reserve(size: number): Span {
    const slot = this.holes.findIndex(hole => hole.size >= size);
    if (slot < 0) {
      const start = this.end;
      this.end += size;
      return {start, size};
    }
    const hole = this.holes[slot];
    const start = hole.start;
    hole.start += size;
    hole.size -= size;
    if (!hole.size) this.holes.splice(slot, 1);
    return {start, size};
  }

  /** Merge adjacent holes. A free tail needs no draw. */
  release(span: Span): void {
    if (!span.size) return;
    let {start, size} = span;
    let i = this.holes.findIndex(hole => hole.start > start);
    if (i < 0) i = this.holes.length;
    const left = this.holes[i - 1];
    if (left && left.start + left.size === start) {
      start = left.start;
      size += left.size;
      this.holes.splice(--i, 1);
    }
    const right = this.holes[i];
    if (right && start + size === right.start) {
      size += right.size;
      this.holes.splice(i, 1);
    }
    if (start + size === this.end) this.end = start;
    else this.holes.splice(i, 0, {start, size});
  }
}

type TileRange = {
  source: FillTile;
  vertices: Span;
  elements: Span;
  picks: Span;
  indices: Uint32Array;
  /** Whether the index buffer holds the triangles, even if the whole style is hidden. */
  enabled: boolean;
};
type PickRange = Readonly<Span & Pick<FillTile, 'data' | 'tile'>>;

// Keep only the owner and row bounds. The allocator can reuse this span immediately.
// No GPU buffers, index arrays or mutable TileRange objects belong to the lookup.
function makePickLookup(owners: readonly PickRange[]) {
  return (row: number) => {
    for (const {start, size, data, tile} of owners) {
      const index = row - start;
      if (index >= 0 && index < size) return {index, object: data[index], tile};
    }
    return null;
  };
}

const STRIDE = 32;
const INDEX_SIZE = 4;

/** The worker and the local fallback both return indices relative to each polygon. */
function getTriangles(data: FillFeature[]) {
  const rows: {geometry: {coordinates: number[][][]}; index: number}[] = [];
  data.forEach(({geometry}, index) => {
    if (geometry?.type === 'Polygon') {
      rows.push({geometry: {coordinates: geometry.coordinates as number[][][]}, index});
    } else if (geometry?.type === 'MultiPolygon') {
      for (const coordinates of geometry.coordinates as number[][][][]) {
        rows.push({geometry: {coordinates}, index});
      }
    }
  });
  let prepared = getFillPolygonData(rows);
  let result: ReturnType<typeof triangulateFillPolygons> | undefined;
  if (!prepared) {
    const polygons = rows.map(row => row.geometry.coordinates);
    result = triangulateFillPolygons(flattenFillPolygons(polygons));
    // Rounded polygons stay the same objects while their distance stays (see `roundFillCorners`).
    // Keep their triangles: a new color, such as from a feature state, gives a new range.
    if (data.some(feature => getSharpFeature(feature) !== feature)) {
      setFillTriangles(polygons, result);
      prepared = getFillPolygonData(rows);
    }
  }
  if (prepared) {
    const {startIndices, attributes} = prepared;
    return {rows, starts: startIndices, positions: attributes.getPolygon.value, indices: attributes.indices};
  }
  const {vertexStarts: starts, positions, indices, indexStarts} = result!;
  for (let i = 0; i < rows.length; i++) {
    for (let j = indexStarts[i]; j < indexStarts[i + 1]; j++) indices[j] += starts[i];
  }
  return {rows, starts, positions, indices};
}

function getColorAt(accessor: ColorAccessor, source: FillTile, index: number): Color {
  return typeof accessor === 'function'
    ? accessor(source.data[index], {index, data: source.data, target: []})
    : accessor;
}

function writeColor(bytes: Uint8Array, offset: number, color: Color): void {
  bytes[offset] = color[0];
  bytes[offset + 1] = color[1];
  bytes[offset + 2] = color[2];
  bytes[offset + 3] = color[3] ?? 255;
}

/** One indexed draw. Inactive ranges contain degenerate triangles. */
export class FillRanges {
  private readonly vertices = new FillAllocator();
  private readonly elements = new FillAllocator();
  private readonly picks = new FillAllocator();
  private readonly ranges = new Map<string, TileRange>();
  vertexBuffer?: Buffer;
  indexBuffer?: Buffer;
  indexCount = 0;
  /** Resolve a row against the visible owners of this update. */
  lookup = makePickLookup([]);

  constructor(private readonly device: Device) {}

  /** Extend capacity with a device copy. Existing offsets and rows stay valid. */
  private grow(previous: Buffer | undefined, bytes: number, usage: number): Buffer {
    if (previous && previous.byteLength >= bytes) return previous;
    const buffer = this.device.createBuffer({
      byteLength: Math.max(4096, 2 ** Math.ceil(Math.log2(bytes))),
      usage: usage | Buffer.COPY_DST | Buffer.COPY_SRC,
      ...(usage === Buffer.INDEX ? {indexType: 'uint32' as const} : {})
    });
    if (previous) {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer({sourceBuffer: previous, destinationBuffer: buffer, size: previous.byteLength});
      this.device.submit(encoder.finish());
      previous.destroy();
    }
    return buffer;
  }

  private setVisible(range: TileRange, visible: boolean): void {
    if (range.enabled === visible) return;
    range.enabled = visible;
    if (!range.indices.length) return;
    this.indexBuffer!.write(visible ? range.indices : new Uint32Array(range.indices.length),
      range.elements.start * INDEX_SIZE);
  }

  private add(source: FillTile): void {
    const {rows, starts, positions, indices} = getTriangles(source.data);
    const vertices = this.vertices.reserve(positions.length / 2);
    const elements = this.elements.reserve(indices.length);
    const picks = this.picks.reserve(source.data.length);
    const range = {source, vertices, elements, picks, indices, enabled: false};
    this.ranges.set(source.tile.id, range);
    if (!indices.length) return;
    if (picks.start + picks.size > 0xffffff) throw new Error('Fill picking range exceeded');
    const bytes = new Uint8Array(vertices.size * STRIDE);
    const floats = new Float32Array(bytes.buffer);
    const words = new Uint32Array(bytes.buffer);
    const {x, y, z} = source.tile.index;
    const scale = 512 / 2 ** z;
    for (let i = 0; i < rows.length; i++) {
      const {index} = rows[i];
      const color = getColorAt(source.color, source, index);
      const next = source.nextColor ? getColorAt(source.nextColor, source, index) : color;
      for (let j = starts[i]; j < starts[i + 1]; j++) {
        const k = j * (STRIDE / 4);
        floats[k] = scale * x;
        floats[k + 1] = 512 - scale * y;
        floats[k + 2] = scale;
        floats[k + 3] = positions[j * 2];
        floats[k + 4] = positions[j * 2 + 1];
        words[k + 5] = picks.start + index;
        writeColor(bytes, k * 4 + 24, color);
        writeColor(bytes, k * 4 + 28, next);
      }
    }
    for (let i = 0; i < indices.length; i++) indices[i] += vertices.start;
    this.vertexBuffer = this.grow(this.vertexBuffer, this.vertices.end * STRIDE, Buffer.VERTEX);
    this.indexBuffer = this.grow(this.indexBuffer, this.elements.end * INDEX_SIZE, Buffer.INDEX);
    this.vertexBuffer.write(bytes, vertices.start * STRIDE);
    this.setVisible(range, true);
  }

  /** Retain hidden tiles until eviction. Only the index range changes on a visibility switch. */
  update(sources: readonly FillTile[]): void {
    const pending = new Map(sources.map(source => [source.tile.id, source]));
    // With the whole style hidden the draw count is zero. Preserve the index bytes until
    // a draw needs them, so that a complete hide and restore needs no uploads.
    const draw = sources.some(source => source.visible);
    for (const [id, range] of this.ranges) {
      const source = pending.get(id);
      if (source && source.tile === range.source.tile && source.version === range.source.version) {
        if (draw) this.setVisible(range, source.visible);
        range.source = source;
        pending.delete(id);
      } else {
        this.setVisible(range, false);
        this.vertices.release(range.vertices);
        this.elements.release(range.elements);
        this.picks.release(range.picks);
        this.ranges.delete(id);
      }
    }
    for (const source of pending.values()) {
      if (source.visible) this.add(source);
    }
    this.indexCount = 0;
    const owners: PickRange[] = [];
    for (const {source, elements, picks} of this.ranges.values()) {
      if (!source.visible) continue;
      this.indexCount = Math.max(this.indexCount, elements.start + elements.size);
      owners.push({start: picks.start, size: picks.size, tile: source.tile, data: source.data});
    }
    this.lookup = makePickLookup(owners);
  }

  /** Dispose of both buffers when deck.gl finalizes the style layer. */
  destroy(): void {
    this.vertexBuffer?.destroy();
    this.indexBuffer?.destroy();
    this.ranges.clear();
    this.lookup = makePickLookup([]);
  }
}
