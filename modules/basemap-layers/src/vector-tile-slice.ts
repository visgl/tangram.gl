// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {SourceTileIndex} from './source-tiles';
import {FieldReader, getRingArea, readLines, TaskTileReadError} from './tile-task-decode';

type Position = number[];

/** The part of an ancestor tile to cut out (see `sliceVectorTile`). */
export type VectorTileSlice = {
  /** The tile that has the bytes. */
  ancestor: SourceTileIndex;
  /** The tile to make: a descendant of `ancestor`. */
  target: SourceTileIndex;
  /** The source layers to keep, or all layers without it. */
  layers?: readonly string[];
};

/**
 * The buffer of a cut tile, in units of an extent of 4096: 16 pixels of a tile of 512 pixels, as
 * MapLibre GL JS cuts a tile. It is in proportion to the extent, but not less than 128 units.
 */
const SLICE_BUFFER = 128;

/**
 * The least extent of a cut layer. The edges of the box cut lines and rings between two units, and MapLibre
 * GL JS draws them with this precision. Without it, a narrow polygon could lose its area.
 */
const MIN_SLICE_EXTENT = 8192;

/** Writes protocol buffer fields to an array of bytes that grows. */
class FieldWriter {
  private bytes = new Uint8Array(1024);
  length = 0;

  private reserve(count: number): void {
    if (this.length + count > this.bytes.length) {
      const bytes = new Uint8Array(Math.max(this.bytes.length * 2, this.length + count));
      bytes.set(this.bytes.subarray(0, this.length));
      this.bytes = bytes;
    }
  }

  clear(): void {
    this.length = 0;
  }

  /** An unsigned varint of at most 32 bits. */
  varint(value: number): void {
    this.reserve(5);
    let rest = value >>> 0;
    while (rest > 0x7f) {
      this.bytes[this.length++] = (rest & 0x7f) | 0x80;
      rest >>>= 7;
    }
    this.bytes[this.length++] = rest;
  }

  /** A zigzag varint. */
  svarint(value: number): void {
    this.varint((value << 1) ^ (value >> 31));
  }

  raw(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }

  /** A length-delimited field. */
  field(tag: number, bytes: Uint8Array): void {
    this.varint((tag << 3) | 2);
    this.varint(bytes.length);
    this.raw(bytes);
  }

  /** The written bytes. They are valid until the next write. */
  view(): Uint8Array {
    return this.bytes.subarray(0, this.length);
  }
}

/** The entries of a key or value table that the cut features use, with their new indices. */
class UsedEntries {
  readonly used: Uint8Array[] = [];
  private readonly indices = new Map<number, number>();

  constructor(private readonly entries: Uint8Array[]) {}

  getIndex(entry: number): number {
    let index = this.indices.get(entry);
    if (index === undefined) {
      if (entry >= this.entries.length) {
        throw new TaskTileReadError('A feature tag is out of range');
      }
      index = this.used.length;
      this.used.push(this.entries[entry]);
      this.indices.set(entry, index);
    }
    return index;
  }
}

/** The point where the line from `a` to `b` has the value `value` on `axis`. */
function intersect(a: Position, b: Position, axis: 0 | 1, value: number): Position {
  const other = a[1 - axis] + ((b[1 - axis] - a[1 - axis]) * (value - a[axis])) / (b[axis] - a[axis]);
  return axis === 0 ? [value, other] : [other, value];
}

/** The parts of a line between `min` and `max` on `axis`. */
function clipLine(line: Position[], axis: 0 | 1, min: number, max: number): Position[][] {
  const parts: Position[][] = [];
  let part: Position[] = [];
  const endPart = () => {
    if (part.length > 1) {
      parts.push(part);
    }
    part = [];
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const [from, to] = [a[axis], b[axis]];
    if ((from < min && to < min) || (from > max && to > max)) {
      endPart();
      continue;
    }
    if (part.length === 0) {
      part.push(from < min ? intersect(a, b, axis, min) : from > max ? intersect(a, b, axis, max) : a);
    }
    if (to < min || to > max) {
      part.push(intersect(a, b, axis, to < min ? min : max));
      endPart();
    } else {
      part.push(b);
    }
  }
  endPart();
  return parts;
}

/** The part of a ring on one side of `limit` on `axis`. The last position is not the first one again. */
function clipRing(ring: Position[], axis: 0 | 1, limit: number, keepsLower: boolean): Position[] {
  const isInside = (position: Position) => (keepsLower ? position[axis] <= limit : position[axis] >= limit);
  const clipped: Position[] = [];
  ring.forEach((position, i) => {
    const previous = ring[(i || ring.length) - 1];
    if (isInside(position) !== isInside(previous)) {
      clipped.push(intersect(previous, position, axis, limit));
    }
    if (isInside(position)) {
      clipped.push(position);
    }
  });
  return clipped;
}

/** Rounds the positions, and removes each one that is the same as the one before it. */
function roundPositions(positions: Position[]): Position[] {
  const rounded: Position[] = [];
  for (const [x, y] of positions) {
    const position = [Math.round(x), Math.round(y)];
    const last = rounded[rounded.length - 1];
    if (!last || last[0] !== position[0] || last[1] !== position[1]) {
      rounded.push(position);
    }
  }
  return rounded;
}

/** A ring without its last position, if that is the first one again. */
function openRing(ring: Position[]): Position[] {
  const last = ring.length - 1;
  return last > 0 && ring[0][0] === ring[last][0] && ring[0][1] === ring[last][1] ? ring.slice(0, -1) : ring;
}

/**
 * Clips the closed rings of a polygon feature. The rings of the result are open. A hole goes with its
 * exterior ring: the MVT decoder finds the exterior rings by the direction of the first ring.
 */
function clipRings(rings: Position[][], min: number, max: number): Position[][] {
  const clippedRings: Position[][] = [];
  let isExteriorPositive: boolean | undefined;
  let hasExterior = false;
  for (const closedRing of rings) {
    const area = getRingArea(closedRing);
    if (area === 0) {
      continue;
    }
    isExteriorPositive ??= area > 0;
    const isExterior = area > 0 === isExteriorPositive;
    if (!isExterior && !hasExterior) {
      continue;
    }
    let ring = closedRing;
    for (const axis of [0, 1] as const) {
      ring = clipRing(clipRing(ring, axis, min, false), axis, max, true);
    }
    ring = openRing(roundPositions(ring));
    // The part outside the box can leave a ring without an area on the edge of the box.
    const clippedArea = ring.length > 2 ? getRingArea(ring) : 0;
    const isKept = clippedArea !== 0 && clippedArea > 0 === area > 0;
    if (isExterior) {
      hasExterior = isKept;
    }
    if (isKept) {
      clippedRings.push(ring);
    }
  }
  return clippedRings;
}

/**
 * The geometry of a feature in the units of the target tile, clipped to its box with the buffer:
 * lines, open rings, or one line for each point. Empty if nothing of the feature is in the box.
 */
function clipGeometry(lines: Position[][], type: number, min: number, max: number): Position[][] {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    for (const [x, y] of line) {
      west = Math.min(west, x);
      east = Math.max(east, x);
      south = Math.min(south, y);
      north = Math.max(north, y);
    }
  }
  if (!(west <= max && east >= min && south <= max && north >= min)) {
    return [];
  }
  const isInside = west >= min && east <= max && south >= min && north <= max;
  if (type === 1) {
    const points = lines.flat().map(point => [point]);
    return isInside ? points : points.filter(([point]) => point.every(value => value >= min && value <= max));
  }
  if (type === 2) {
    return isInside
      ? lines
      : lines
          .flatMap(line => clipLine(line, 0, min, max))
          .flatMap(line => clipLine(line, 1, min, max))
          .map(roundPositions)
          .filter(line => line.length > 1);
  }
  if (type === 3) {
    return isInside ? lines.map(openRing) : clipRings(lines, min, max);
  }
  return [];
}

/** Writes the commands of a geometry (see the Mapbox Vector Tile specification, 4.3). */
function writeGeometry(writer: FieldWriter, lines: Position[][], type: number): void {
  let [x, y] = [0, 0];
  const writePosition = (position: Position) => {
    writer.svarint(position[0] - x);
    writer.svarint(position[1] - y);
    [x, y] = position;
  };
  if (type === 1) {
    writer.varint((lines.length << 3) | 1);
    lines.forEach(([point]) => writePosition(point));
    return;
  }
  for (const line of lines) {
    writer.varint((1 << 3) | 1);
    writePosition(line[0]);
    if (line.length > 1) {
      writer.varint(((line.length - 1) << 3) | 2);
      line.slice(1).forEach(writePosition);
    }
    if (type === 3) {
      writer.varint((1 << 3) | 7);
    }
  }
}

/** The content of a length-delimited field. Moves the reader after it. */
function readBytes(reader: FieldReader): Uint8Array {
  const end = reader.end();
  const bytes = reader.bytes.subarray(reader.pos, end);
  reader.pos = end;
  return bytes;
}

/**
 * Cuts the tile `target` out of the bytes of its ancestor, as MapLibre GL JS cuts a tile of a
 * `sparse` source, and gives the bytes of a Mapbox Vector Tile. The features keep their ids, their
 * properties and their order. A layer with an extent below `MIN_SLICE_EXTENT` gets a multiple of it, and
 * the features go on past the edges of the tile, in a buffer (see `SLICE_BUFFER`). A layer without a
 * feature in the tile is not in the result. Throws if the bytes are not a vector tile.
 */
export function sliceVectorTile(bytes: ArrayBuffer, {ancestor, target, layers}: VectorTileSlice): ArrayBuffer {
  const reader = new FieldReader(new Uint8Array(bytes));
  const tile = new FieldWriter();
  while (reader.pos < reader.bytes.length) {
    const field = reader.varint();
    if (field !== ((3 << 3) | 2)) {
      reader.skip(field & 0x7);
      continue;
    }
    const layer = sliceLayer(new FieldReader(readBytes(reader)), ancestor, target, layers);
    if (layer) {
      tile.field(3, layer);
    }
  }
  if (reader.pos > reader.bytes.length) {
    throw new TaskTileReadError('A field ends after the tile');
  }
  return tile.view().slice().buffer as ArrayBuffer;
}

/** The bytes of the part of a source layer in the target tile, or null if there is no feature. */
function sliceLayer(
  reader: FieldReader,
  ancestor: SourceTileIndex,
  target: SourceTileIndex,
  names?: readonly string[]
): Uint8Array | null {
  const end = reader.bytes.length;
  const layer = new FieldWriter();
  const features: Uint8Array[] = [];
  const keys: Uint8Array[] = [];
  const values: Uint8Array[] = [];
  let extent = 4096;
  while (reader.pos < end) {
    const start = reader.pos;
    const field = reader.varint();
    const tag = field >> 3;
    if (tag >= 2 && tag <= 4) {
      if ((field & 0x7) !== 2) {
        throw new TaskTileReadError(`A layer field ${tag} has the wire type ${field & 0x7}`);
      }
      (tag === 2 ? features : tag === 3 ? keys : values).push(readBytes(reader));
      continue;
    }
    const valueStart = reader.pos;
    if (field === ((1 << 3) | 2)) {
      if (names && !names.includes(reader.string())) {
        return null;
      }
    } else if (field === 5 << 3) {
      extent = reader.varint();
      continue;
    }
    // The name, the version and unknown fields stay as they are.
    reader.pos = valueStart;
    reader.skip(field & 0x7);
    layer.raw(reader.bytes.subarray(start, reader.pos));
  }

  const precision = Math.max(1, Math.ceil(MIN_SLICE_EXTENT / extent));
  const tileScale = 2 ** (target.z - ancestor.z);
  const scale = tileScale * precision;
  const buffer = Math.max(SLICE_BUFFER, Math.round((SLICE_BUFFER * extent) / 4096)) * precision;
  extent *= precision;
  layer.varint(5 << 3);
  layer.varint(extent);
  const offsetX = (target.x - ancestor.x * tileScale) * extent;
  const offsetY = (target.y - ancestor.y * tileScale) * extent;
  const usedKeys = new UsedEntries(keys);
  const usedValues = new UsedEntries(values);
  const feature = new FieldWriter();
  const part = new FieldWriter();
  let isEmpty = true;
  for (const featureBytes of features) {
    const fields = readFeatureFields(new FieldReader(featureBytes));
    if (fields.geometry < 0) {
      continue;
    }
    const lines = readLines(fields.reader, fields.geometry);
    for (const line of lines) {
      for (const position of line) {
        position[0] = position[0] * scale - offsetX;
        position[1] = position[1] * scale - offsetY;
      }
    }
    const geometry = clipGeometry(lines, fields.type, -buffer, extent + buffer);
    if (geometry.length === 0) {
      continue;
    }
    isEmpty = false;
    feature.clear();
    fields.kept.forEach(bytes => feature.raw(bytes));
    if (fields.tags.length > 0) {
      part.clear();
      for (const bytes of fields.tags) {
        const tags = new FieldReader(bytes);
        while (tags.pos < bytes.length) {
          part.varint(usedKeys.getIndex(tags.varint()));
          part.varint(usedValues.getIndex(tags.varint()));
        }
      }
      feature.field(2, part.view());
    }
    part.clear();
    writeGeometry(part, geometry, fields.type);
    feature.field(4, part.view());
    layer.field(2, feature.view());
  }
  if (isEmpty) {
    return null;
  }
  usedKeys.used.forEach(key => layer.field(3, key));
  usedValues.used.forEach(value => layer.field(4, value));
  return layer.view();
}

/** The fields of a feature message: `kept` are the bytes of all fields but the tags and the geometry. */
function readFeatureFields(reader: FieldReader) {
  const kept: Uint8Array[] = [];
  const tags: Uint8Array[] = [];
  let geometry = -1;
  let type = 0;
  while (reader.pos < reader.bytes.length) {
    const start = reader.pos;
    const field = reader.varint();
    if (field === ((2 << 3) | 2)) {
      tags.push(readBytes(reader));
      continue;
    }
    if (field === ((4 << 3) | 2)) {
      geometry = reader.pos;
      reader.skip(2);
      continue;
    }
    if (field === 3 << 3) {
      const valueStart = reader.pos;
      type = reader.varint();
      reader.pos = valueStart;
    }
    reader.skip(field & 0x7);
    kept.push(reader.bytes.subarray(start, reader.pos));
  }
  return {reader, kept, tags, geometry, type};
}
