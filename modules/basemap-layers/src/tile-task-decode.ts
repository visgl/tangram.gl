// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {TileDecodeOptions} from './tile-decode';

/**
 * A feature of a vector tile as the tile worker reads it before the filters: the MVT geometry
 * type code (1 point, 2 line, 3 polygon), which the filters read as `["geometry-type"]` (see
 * `getStyleGeometryType`), the id and the properties, as the MVT decoder gives them. The geometry
 * is decoded only for the features that a filter selects (see `TaskTile.getGeometry`).
 */
export type TaskTileFeature = {
  type: 1 | 2 | 3;
  id?: number;
  /** The properties, or with `readTaskTile`'s `keys`, only these properties. */
  properties: Record<string, unknown>;
  sourceLayer?: string;
  /** The index of the feature in the tile, for the worker (the decoder's features do not have it). */
  index: number;
};

/** A GeoJSON geometry as the MVT decoder makes it for a feature. */
export type TaskTileGeometry = {type: string; coordinates: unknown[]};

/**
 * The features of a vector tile, in the order of the MVT decoder, and the geometry of each one
 * on demand. See `readTaskTile`.
 */
export type TaskTile = {
  features: TaskTileFeature[];
  /** The geometry of feature `index`, as the MVT decoder makes it. */
  getGeometry: (index: number) => TaskTileGeometry;
  /**
   * Writes the geometry of feature `index` without nested arrays, as the tile worker writes
   * that of `getGeometry` in its columns (see `TileTaskFeatures`): the length of each nested
   * array, depth first, to `lengths`, and the x and y of each position to `positions`. Returns
   * the index of the geometry type in `GEOMETRY_TYPES`.
   */
  writeGeometry: (index: number, lengths: NumberSink, positions: NumberSink) => number;
  /**
   * Writes all properties of feature `index`, as the MVT decoder gives them, as pairs of a key
   * index and a value index into `getTables()`: in the order of the tile, with a later pair of a
   * key in place of an earlier one, as an object gets them in this order.
   */
  writeProperties: (index: number, pairs: NumberSink) => void;
  /** The keys and the values that `writeProperties` wrote the indices of. */
  getTables: () => {keys: string[]; values: unknown[]};
};

/** A list that numbers are added to. */
export type NumberSink = {push: (value: number) => void};

/**
 * Thrown when the tile has data that this reader does not read as the MVT decoder does (an
 * unknown field shape, an index out of range, an empty point geometry). The caller then decodes
 * the tile with the MVT decoder.
 */
export class TaskTileReadError extends Error {}

const textDecoder = new TextDecoder('utf-8');
const shortTextDecoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});

/** A reader of protocol buffer fields, as the MVT decoder reads them. */
export class FieldReader {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  /** An unsigned varint, as a number. With `signed`, a 64-bit two's complement varint. */
  varint(signed = false): number {
    const {bytes} = this;
    let byte = bytes[this.pos++];
    if (byte < 0x80) {
      return byte;
    }
    let low = byte & 0x7f;
    byte = bytes[this.pos++];
    low |= (byte & 0x7f) << 7;
    if (byte < 0x80) {
      return low;
    }
    byte = bytes[this.pos++];
    low |= (byte & 0x7f) << 14;
    if (byte < 0x80) {
      return low;
    }
    byte = bytes[this.pos++];
    low |= (byte & 0x7f) << 21;
    if (byte < 0x80) {
      return low;
    }
    return this.varintHigh(low, signed);
  }

  /** The bits past the first 28 of a varint. */
  private varintHigh(low28: number, signed: boolean): number {
    const {bytes} = this;
    let byte = bytes[this.pos];
    const low = low28 | ((byte & 0x0f) << 28);
    let high = (byte & 0x70) >> 4;
    this.pos++;
    let shift = 3;
    while (byte >= 0x80) {
      if (shift > 31) {
        throw new TaskTileReadError('A varint has more than 10 bytes');
      }
      byte = bytes[this.pos++];
      high |= (shift === 31 ? byte & 0x01 : byte & 0x7f) << shift;
      shift += 7;
    }
    // Each varint with a byte after the end of the tile gets here: `undefined` is not below 0x80.
    if (this.pos > bytes.length) {
      throw new TaskTileReadError('A varint ends after the tile');
    }
    return signed ? high * 0x100000000 + (low >>> 0) : (high >>> 0) * 0x100000000 + (low >>> 0);
  }

  /** The end of a length-delimited value: its length, read here, after the current position. */
  end(): number {
    const end = this.varint() + this.pos;
    if (end > this.bytes.length) {
      throw new TaskTileReadError('A value ends after the tile');
    }
    return end;
  }

  /** A zigzag varint. */
  svarint(): number {
    const {bytes} = this;
    // One or two bytes, the most common in geometry: integer arithmetic.
    const first = bytes[this.pos];
    if (first < 0x80) {
      this.pos++;
      return (first >>> 1) ^ -(first & 1);
    }
    const second = bytes[this.pos + 1];
    if (second < 0x80) {
      this.pos += 2;
      const value = (first & 0x7f) | (second << 7);
      return (value >>> 1) ^ -(value & 1);
    }
    const value = this.varint();
    return value % 2 === 1 ? (value + 1) / -2 : value / 2;
  }

  /**
   * A string. The MVT decoder decodes a string of 12 bytes or more with `TextDecoder`, and a
   * shorter one with its own code, which gives the same text for valid UTF-8 and keeps a leading
   * byte order mark. A shorter string that is not valid UTF-8 throws `TaskTileReadError`.
   */
  string(): string {
    const end = this.end();
    const start = this.pos;
    this.pos = end;
    const {bytes} = this;
    if (end - start >= 12) {
      return textDecoder.decode(bytes.subarray(start, end));
    }
    let value = '';
    for (let i = start; i < end; i++) {
      if (bytes[i] >= 0x80) {
        try {
          return shortTextDecoder.decode(bytes.subarray(start, end));
        } catch {
          throw new TaskTileReadError('A string is not valid UTF-8');
        }
      }
      value += String.fromCharCode(bytes[i]);
    }
    return value;
  }

  float(): number {
    const value = this.view.getFloat32(this.pos, true);
    this.pos += 4;
    return value;
  }

  double(): number {
    const value = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return value;
  }

  /** Skips the value of a field with wire type `wireType`. */
  skip(wireType: number): void {
    if (wireType === 0) {
      while (this.bytes[this.pos++] > 0x7f) {
        // The varint continues.
      }
    } else if (wireType === 2) {
      this.pos = this.end();
    } else if (wireType === 5) {
      this.pos += 4;
    } else if (wireType === 1) {
      this.pos += 8;
    } else {
      throw new TaskTileReadError(`Unknown wire type ${wireType}`);
    }
  }
}

/** One layer of the tile: its name, extent, key and value tables and feature positions. */
type TaskTileLayer = {
  name: string;
  extent: number;
  keys: string[];
  values: unknown[];
  /** The position of the length of each feature message. */
  features: number[];
};

function readValue(reader: FieldReader): unknown {
  const end = reader.end();
  let value: unknown = null;
  while (reader.pos < end) {
    const tag = reader.varint() >> 3;
    if (tag === 1) {
      value = reader.string();
    } else if (tag === 2) {
      value = reader.float();
    } else if (tag === 3) {
      value = reader.double();
    } else if (tag === 4) {
      value = reader.varint(true);
    } else if (tag === 5) {
      value = reader.varint();
    } else if (tag === 6) {
      value = reader.svarint();
    } else if (tag === 7) {
      value = Boolean(reader.varint());
    } else {
      // The MVT decoder reads the rest of this message as fields; read the tile with it.
      throw new TaskTileReadError(`A value has the field ${tag}`);
    }
  }
  return value;
}

function readLayer(reader: FieldReader, end: number): TaskTileLayer {
  const layer: TaskTileLayer = {name: '', extent: 4096, keys: [], values: [], features: []};
  while (reader.pos < end) {
    const field = reader.varint();
    const tag = field >> 3;
    const wireType = field & 0x7;
    if (tag === 15 && wireType === 0) {
      reader.varint();
    } else if (tag === 1 && wireType === 2) {
      layer.name = reader.string();
    } else if (tag === 5 && wireType === 0) {
      layer.extent = reader.varint();
    } else if (tag === 2 && wireType === 2) {
      layer.features.push(reader.pos);
      reader.skip(2);
    } else if (tag === 3 && wireType === 2) {
      layer.keys.push(reader.string());
    } else if (tag === 4 && wireType === 2) {
      layer.values.push(readValue(reader));
    } else if (tag === 15 || tag === 1 || tag === 5 || tag === 2 || tag === 3 || tag === 4) {
      throw new TaskTileReadError(`A layer field ${tag} has the wire type ${wireType}`);
    } else {
      reader.skip(wireType);
    }
  }
  return layer;
}

/** The layers of the tile by name, as the MVT decoder keeps them: the last layer of a name. */
function readLayers(reader: FieldReader): Record<string, TaskTileLayer> {
  const layers: Record<string, TaskTileLayer> = Object.create(null);
  const end = reader.bytes.length;
  while (reader.pos < end) {
    const field = reader.varint();
    const tag = field >> 3;
    const wireType = field & 0x7;
    if (tag === 3) {
      if (wireType !== 2) {
        throw new TaskTileReadError(`A tile field 3 has the wire type ${wireType}`);
      }
      const layerEnd = reader.end();
      const layer = readLayer(reader, layerEnd);
      if (layer.features.length > 0) {
        layers[layer.name] = layer;
      }
    } else {
      reader.skip(wireType);
    }
  }
  if (reader.pos > end) {
    throw new TaskTileReadError('A field ends after the tile');
  }
  return layers;
}

/** Sets `properties[key] = value` as the MVT decoder does. */
function setProperty(properties: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(properties, key, {value, enumerable: true, configurable: true, writable: true});
  } else {
    properties[key] = value;
  }
}

/**
 * Reads the feature message at `position` of `layer`: its id, type and properties. Returns the
 * position of the geometry's length, or -1 for a feature without geometry.
 */
/** The fields of a feature message (see `readFeature`). */
type FeatureFields = {
  type: number;
  id: number | null;
  properties: Record<string, unknown>;
  /** The position of the length of the tags, -1 for none, -2 for more than one tags field. */
  tags: number;
};

/**
 * Reads the feature message at `position` of `layer`: its id, type and the properties whose key
 * index has `keep` set (all with no `keep`). Returns the position of the geometry's length, or -1
 * for a feature without geometry.
 */
function readFeature(
  reader: FieldReader,
  layer: TaskTileLayer,
  keep: Uint8Array | null,
  position: number,
  feature: FeatureFields
): number {
  reader.pos = position;
  const end = reader.end();
  let geometry = -1;
  while (reader.pos < end) {
    const field = reader.varint();
    const tag = field >> 3;
    const wireType = field & 0x7;
    if (tag === 1 && wireType === 0) {
      feature.id = reader.varint();
    } else if (tag === 2 && wireType === 2) {
      feature.tags = feature.tags === -1 ? reader.pos : -2;
      const tagsEnd = reader.end();
      while (reader.pos < tagsEnd) {
        const keyIndex = reader.varint();
        const valueIndex = reader.varint();
        if (keyIndex >= layer.keys.length || valueIndex >= layer.values.length) {
          throw new TaskTileReadError('A feature tag is out of range');
        }
        if (keep === null || keep[keyIndex] === 1) {
          setProperty(feature.properties, layer.keys[keyIndex], layer.values[valueIndex]);
        }
      }
    } else if (tag === 3 && wireType === 0) {
      feature.type = reader.varint();
    } else if (tag === 4 && wireType === 2) {
      geometry = reader.pos;
      reader.skip(2);
    } else if (tag >= 1 && tag <= 4) {
      throw new TaskTileReadError(`A feature field ${tag} has the wire type ${wireType}`);
    } else {
      reader.skip(wireType);
    }
  }
  return geometry;
}

/** The signed area of a ring of the MVT decoder (see its `classifyRings`). */
export function getRingArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const p1 = ring[i];
    const p2 = ring[j];
    sum += (p2[0] - p1[0]) * (p1[1] + p2[1]);
  }
  return sum;
}

/** The polygons of the rings of a polygon feature, as the MVT decoder groups them. */
function groupRings(rings: number[][][]): number[][][][] {
  if (rings.length <= 1) {
    return [rings];
  }
  const polygons: number[][][][] = [];
  let polygon: number[][][] | undefined;
  let clockwise: boolean | undefined;
  for (const ring of rings) {
    const area = getRingArea(ring);
    if (area === 0) {
      continue;
    }
    if (clockwise === undefined) {
      clockwise = area < 0;
    }
    if (clockwise === area < 0) {
      if (polygon) {
        polygons.push(polygon);
      }
      polygon = [ring];
    } else if (polygon) {
      polygon.push(ring);
    }
  }
  if (polygon) {
    polygons.push(polygon);
  }
  return polygons;
}

/** The lines of a geometry message, in tile units, as the MVT decoder reads them. */
export function readLines(reader: FieldReader, position: number): number[][][] {
  reader.pos = position;
  const end = reader.end();
  let command = 1;
  let count = 0;
  let x = 0;
  let y = 0;
  const lines: number[][][] = [];
  let line: number[][] | undefined;
  while (reader.pos < end) {
    if (count <= 0) {
      const commandAndCount = reader.varint();
      command = commandAndCount & 0x7;
      count = commandAndCount >> 3;
    }
    count--;
    if (command === 1 || command === 2) {
      x += reader.svarint();
      y += reader.svarint();
      if (command === 1) {
        if (line) {
          lines.push(line);
        }
        line = [];
      }
      if (line) {
        line.push([x, y]);
      }
    } else if (command === 7) {
      if (line) {
        line.push(line[0].slice());
      }
    } else {
      throw new TaskTileReadError(`unknown command ${command}`);
    }
  }
  if (line) {
    lines.push(line);
  }
  return lines;
}

/** Divides each position by `extent`, in place, as the decoder's local coordinates. */
function toLocal(points: number[][], extent: number): void {
  for (const point of points) {
    point[0] /= extent;
    point[1] /= extent;
  }
}

/** The GeoJSON geometry of a feature, as the MVT decoder makes it with local coordinates. */
function readGeometry(reader: FieldReader, position: number, type: number, extent: number): TaskTileGeometry {
  if (position < 0) {
    throw new TaskTileReadError('A feature has no geometry');
  }
  const lines = readLines(reader, position);
  let coordinates: unknown[];
  let name: string;
  if (type === 1) {
    if (lines.length === 0) {
      throw new TaskTileReadError('A point feature has no positions');
    }
    const points = lines.map(line => line[0]);
    toLocal(points, extent);
    coordinates = points;
    name = 'Point';
  } else if (type === 2) {
    for (const line of lines) {
      toLocal(line, extent);
    }
    coordinates = lines;
    name = 'LineString';
  } else {
    const polygons = groupRings(lines);
    for (const polygon of polygons) {
      for (const ring of polygon) {
        toLocal(ring, extent);
      }
    }
    coordinates = polygons;
    name = 'Polygon';
  }
  if (coordinates.length === 1) {
    return {type: name, coordinates: coordinates[0] as unknown[]};
  }
  return {type: `Multi${name}`, coordinates};
}

/** The index of each key and value of a layer in the tables of `PropertyTables`, -1 for none. */
type LayerTableIndices = {keys: Int32Array; values: Int32Array; name: number};

/**
 * The keys and the values of the properties of the selected features, each layer's key and value
 * once, without the keys and values that no selected feature has.
 */
class PropertyTables {
  readonly keys: string[] = [];
  readonly values: unknown[] = [];
  private readonly layers = new Map<TaskTileLayer, LayerTableIndices>();
  private readonly layerProperty: string | null;
  private layerPropertyIndex = -1;

  constructor(layerProperty: string | number | null | undefined) {
    this.layerProperty = layerProperty ? String(layerProperty) : null;
  }

  /** Writes the pairs of the tags at `tags` of a feature of `layer` (see `writeProperties`). */
  write(reader: FieldReader, layer: TaskTileLayer, tags: number, pairs: NumberSink): void {
    if (tags === -2) {
      throw new TaskTileReadError('A feature has more than one tags field');
    }
    let indices = this.layers.get(layer);
    if (!indices) {
      indices = {
        keys: new Int32Array(layer.keys.length).fill(-1),
        values: new Int32Array(layer.values.length).fill(-1),
        name: -1
      };
      this.layers.set(layer, indices);
    }
    if (tags >= 0) {
      reader.pos = tags;
      const end = reader.end();
      while (reader.pos < end) {
        const keyIndex = reader.varint();
        const valueIndex = reader.varint();
        let key = indices.keys[keyIndex];
        if (key < 0) {
          key = this.keys.push(layer.keys[keyIndex]) - 1;
          indices.keys[keyIndex] = key;
        }
        let value = indices.values[valueIndex];
        if (value < 0) {
          value = this.values.push(layer.values[valueIndex]) - 1;
          indices.values[valueIndex] = value;
        }
        pairs.push(key);
        pairs.push(value);
      }
    }
    if (this.layerProperty !== null) {
      // The decoder sets the layer name last.
      if (this.layerPropertyIndex < 0) {
        this.layerPropertyIndex = this.keys.push(this.layerProperty) - 1;
      }
      if (indices.name < 0) {
        indices.name = this.values.push(layer.name) - 1;
      }
      pairs.push(this.layerPropertyIndex);
      pairs.push(indices.name);
    }
  }
}

/**
 * The positions of the lines of one geometry message in tile units, kept between features: line
 * `i` has the positions `starts[i]` to `starts[i + 1]` (`starts[count]` is the end).
 */
class LineBuffer {
  positions = new Float64Array(1024);
  starts = new Uint32Array(64);
  /** The count of lines. */
  count = 0;
  /** The count of positions. */
  length = 0;

  addPosition(x: number, y: number): void {
    if (this.length * 2 + 2 > this.positions.length) {
      const positions = new Float64Array(this.positions.length * 2);
      positions.set(this.positions);
      this.positions = positions;
    }
    this.positions[this.length * 2] = x;
    this.positions[this.length * 2 + 1] = y;
    this.length++;
  }

  addLine(): void {
    if (this.count + 2 > this.starts.length) {
      const starts = new Uint32Array(this.starts.length * 2);
      starts.set(this.starts);
      this.starts = starts;
    }
    this.starts[this.count++] = this.length;
  }
}

const lineBuffer = new LineBuffer();

/** Reads the lines of a geometry message into `lineBuffer`, as `readLines` reads them. */
function readLineBuffer(reader: FieldReader, position: number): LineBuffer {
  const lines = lineBuffer;
  lines.count = 0;
  lines.length = 0;
  reader.pos = position;
  const end = reader.end();
  let command = 1;
  let count = 0;
  let x = 0;
  let y = 0;
  while (reader.pos < end) {
    if (count <= 0) {
      const commandAndCount = reader.varint();
      command = commandAndCount & 0x7;
      count = commandAndCount >> 3;
    }
    count--;
    if (command === 1 || command === 2) {
      x += reader.svarint();
      y += reader.svarint();
      if (command === 1) {
        lines.addLine();
      }
      if (lines.count > 0) {
        lines.addPosition(x, y);
      }
    } else if (command === 7) {
      if (lines.count > 0) {
        const first = lines.starts[lines.count - 1] * 2;
        lines.addPosition(lines.positions[first], lines.positions[first + 1]);
      }
    } else {
      throw new TaskTileReadError(`unknown command ${command}`);
    }
  }
  lines.starts[lines.count] = lines.length;
  return lines;
}

/** The signed area of line `line` of `lines`, as `getRingArea` gives it for its ring. */
function getLineArea(lines: LineBuffer, line: number): number {
  const {positions} = lines;
  const start = lines.starts[line];
  const end = lines.starts[line + 1];
  let sum = 0;
  for (let i = start, j = end - 1; i < end; j = i++) {
    sum += (positions[j * 2] - positions[i * 2]) * (positions[i * 2 + 1] + positions[j * 2 + 1]);
  }
  return sum;
}

/** The polygons of the rings of `lines`, as line indices, as `groupRings` groups them. */
function groupLineRings(lines: LineBuffer): number[][] {
  if (lines.count <= 1) {
    return [lines.count === 1 ? [0] : []];
  }
  const polygons: number[][] = [];
  let polygon: number[] | undefined;
  let clockwise: boolean | undefined;
  for (let ring = 0; ring < lines.count; ring++) {
    const area = getLineArea(lines, ring);
    if (area === 0) {
      continue;
    }
    if (clockwise === undefined) {
      clockwise = area < 0;
    }
    if (clockwise === area < 0) {
      if (polygon) {
        polygons.push(polygon);
      }
      polygon = [ring];
    } else if (polygon) {
      polygon.push(ring);
    }
  }
  if (polygon) {
    polygons.push(polygon);
  }
  return polygons;
}

/** Writes position `index` of `lines`, in local coordinates. */
function writePosition(lines: LineBuffer, index: number, extent: number, positions: NumberSink): void {
  positions.push(lines.positions[index * 2] / extent);
  positions.push(lines.positions[index * 2 + 1] / extent);
}

/** Writes line `line` of `lines`: its length, then its positions. */
function writeLine(
  lines: LineBuffer,
  line: number,
  extent: number,
  lengths: NumberSink,
  positions: NumberSink
): void {
  const start = lines.starts[line];
  const end = lines.starts[line + 1];
  lengths.push(end - start);
  for (let i = start; i < end; i++) {
    writePosition(lines, i, extent, positions);
  }
}

/** Writes the rings of a polygon: their count, then each ring. */
function writeRings(
  lines: LineBuffer,
  rings: readonly number[],
  extent: number,
  lengths: NumberSink,
  positions: NumberSink
): void {
  lengths.push(rings.length);
  for (const ring of rings) {
    writeLine(lines, ring, extent, lengths, positions);
  }
}

/**
 * Writes the geometry of a feature as `readGeometry` makes it, without nested arrays (see
 * `TaskTile.writeGeometry`). Returns the index of its type in `GEOMETRY_TYPES`.
 */
function writeGeometry(
  reader: FieldReader,
  position: number,
  type: number,
  extent: number,
  lengths: NumberSink,
  positions: NumberSink
): number {
  if (position < 0) {
    throw new TaskTileReadError('A feature has no geometry');
  }
  const lines = readLineBuffer(reader, position);
  if (type === 1) {
    if (lines.count === 0) {
      throw new TaskTileReadError('A point feature has no positions');
    }
    if (lines.count > 1) {
      lengths.push(lines.count);
    }
    for (let line = 0; line < lines.count; line++) {
      writePosition(lines, lines.starts[line], extent, positions);
    }
    return lines.count === 1 ? 0 : 1;
  }
  if (type === 2) {
    if (lines.count !== 1) {
      lengths.push(lines.count);
    }
    for (let line = 0; line < lines.count; line++) {
      writeLine(lines, line, extent, lengths, positions);
    }
    return lines.count === 1 ? 2 : 3;
  }
  const polygons = groupLineRings(lines);
  if (polygons.length === 1) {
    writeRings(lines, polygons[0], extent, lengths, positions);
    return 4;
  }
  lengths.push(polygons.length);
  for (const polygon of polygons) {
    writeRings(lines, polygon, extent, lengths, positions);
  }
  return 5;
}

/**
 * Reads the features of a vector tile as the MVT decoder does with local coordinates (see
 * `decodeTileFeatures`), but decodes the geometry of a feature only when `getGeometry` or
 * `writeGeometry` asks for it. With `keys`, the features have only the properties of these keys
 * and of `mvt.layerProperty`, which is all that the filters read: `writeProperties` writes all of
 * them. Null when the options ask for other coordinates. Throws `TaskTileReadError` for data
 * that it does not read as the decoder does.
 */
export function readTaskTile(
  bytes: ArrayBuffer,
  mvt: TileDecodeOptions,
  keys: ReadonlySet<string> | null = null
): TaskTile | null {
  if ((mvt.coordinates || 'local') !== 'local') {
    return null;
  }
  const features: TaskTileFeature[] = [];
  const geometries: number[] = [];
  const tagPositions: number[] = [];
  const featureLayers: TaskTileLayer[] = [];
  const reader = new FieldReader(new Uint8Array(bytes));
  if (bytes.byteLength > 0) {
    const layers = readLayers(reader);
    const layerNames = Array.isArray(mvt.layers) ? mvt.layers : Object.keys(layers);
    for (const layerName of layerNames) {
      const layer = layers[layerName];
      if (!layer) {
        continue;
      }
      const keep = keys ? Uint8Array.from(layer.keys, key => (keys.has(key) ? 1 : 0)) : null;
      for (const position of layer.features) {
        const read: FeatureFields = {type: 0, id: null, properties: {}, tags: -1};
        geometries.push(readFeature(reader, layer, keep, position, read));
        tagPositions.push(read.tags);
        if (read.type !== 1 && read.type !== 2 && read.type !== 3) {
          // The decoder fails on such a feature.
          throw new TaskTileReadError(`A feature has the type ${read.type}`);
        }
        const feature: TaskTileFeature = {type: read.type, properties: read.properties, index: features.length};
        if (read.id !== null) {
          feature.id = read.id;
        }
        if (mvt.layerProperty) {
          feature.properties[mvt.layerProperty] = layerName;
        }
        if (mvt.sourceLayer) {
          feature.sourceLayer = layerName;
        }
        features.push(feature);
        featureLayers.push(layer);
      }
    }
  }
  const tables = new PropertyTables(mvt.layerProperty);
  return {
    features,
    getGeometry: index =>
      readGeometry(reader, geometries[index], features[index].type, featureLayers[index].extent),
    writeGeometry: (index, lengths, positions) =>
      writeGeometry(
        reader,
        geometries[index],
        features[index].type,
        featureLayers[index].extent,
        lengths,
        positions
      ),
    writeProperties: (index, pairs) =>
      tables.write(reader, featureLayers[index], tagPositions[index], pairs),
    getTables: () => ({keys: tables.keys, values: tables.values})
  };
}
