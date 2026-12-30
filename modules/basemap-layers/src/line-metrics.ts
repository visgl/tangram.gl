// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_deepEqual as deepEqual, createIterable} from '@deck.gl/core';
import type {Attribute, Layer, UpdateParameters} from '@deck.gl/core';
import type {CRSDescriptor} from '@math.gl/geospatial/projection';
import {isGeographicViewport, lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';
import {getLastVertex} from './ring-vertices';

/** The distances of one rendered segment of a path, in units of the Web Mercator world. */
export type SegmentDistances = {
  /** From the start of the path to the segment's start. */
  start: number;
  /** From the start of the path to the segment's end. */
  end: number;
  /** The path's length. */
  length: number;
  /** The distance that dashes and patterns have at the start of the path (see `getRingPhase`). */
  phase: number;
};

/** The object of a path, as deck.gl gives it to accessors, and the props of its layer. */
export type PathRow = {
  object: any;
  objectInfo: any;
  props: Record<string, any>;
};

/** The value of an accessor prop for one path. A constant is the value itself. */
export function getAccessorValue(accessor: unknown, {object, objectInfo}: PathRow): any {
  return typeof accessor === 'function' ? accessor(object, objectInfo) : accessor;
}

/**
 * Updates the attributes that carry the values of these accessors when one of them is another
 * constant. deck.gl compares only the constant of an attribute that has a single accessor.
 */
export function updateSharedConstants(
  layer: Layer<any>,
  {props, oldProps}: UpdateParameters<Layer<any>>,
  accessors: string[]
): void {
  for (const accessor of accessors) {
    const value = props[accessor];
    if (typeof value !== 'function' && !deepEqual(value, oldProps[accessor], 1)) {
      layer.getAttributeManager()?.invalidate(accessor);
    }
  }
}

/**
 * The `line-progress` at a segment's start and end. `getLineClip` gives the part of the whole line
 * that a path is, `[start, end]` in 0 to 1, and the progress runs along the path by distance.
 */
export function getSegmentProgress(
  {start, end, length}: SegmentDistances,
  row: PathRow
): [number, number] {
  const [clipStart, clipEnd] = getAccessorValue(row.props.getLineClip, row);
  const getProgress = (distance: number) =>
    clipStart + (clipEnd - clipStart) * (length > 0 ? distance / length : 0);
  return [getProgress(start), getProgress(end)];
}

/** From this tile zoom on, MapLibre GL JS does not divide the lines of a globe. */
const UNDIVIDED_GLOBE_ZOOM = 9;
/** The units of MapLibre GL JS across a vector tile. It rounds the vertices to them. */
const TILE_UNITS = 8192;

/**
 * The distance that the dashes and the pattern of a path have at its start. It is 0 for a line. For the
 * ring of a polygon, it is the length of the ring's last segment: MapLibre GL JS measures a ring from
 * the vertex before its start. In a globe's tile of a zoom below `UNDIVIDED_GLOBE_ZOOM` (`globeZoom`),
 * MapLibre first divides the lines along a grid with cells of 1 unit of the Web Mercator world, so the
 * last segment is then the last of these pieces.
 */
function getRingPhase(
  row: any,
  project: (position: number[]) => number[],
  globeZoom?: number
): number {
  // `GeoJsonLayer` gives a ring as a line string, with the feature that it is from.
  const type = row?.__source?.object?.geometry?.type;
  if (type !== 'Polygon' && type !== 'MultiPolygon') {
    return 0;
  }
  const {coordinates} = row.geometry;
  let [from, to] = [getLastVertex(coordinates), coordinates[0]].map(project);
  let share = 1;
  if (globeZoom !== undefined && globeZoom < UNDIVIDED_GLOBE_ZOOM) {
    const scale = (TILE_UNITS * 2 ** globeZoom) / MERCATOR_WORLD_SIZE;
    const round = (position: number[]) => position.map(value => Math.round(value * scale) / scale);
    [from, to] = [round(from), round(to)];
    for (const axis of [0, 1]) {
      const length = to[axis] - from[axis];
      // The distance from the last edge of the grid before the start of the ring.
      const start = Math.sign(length) * to[axis];
      share = Math.min(share, (start - Math.ceil(start) + 1) / Math.abs(length));
    }
  }
  return share * Math.hypot(to[0] - from[0], to[1] - from[1]);
}

/**
 * An attribute `update` for a `PathLayer` that writes `size` values per rendered segment, from
 * `getValues` given the segment's distances and its path. The distances are measured between the
 * positions as deck.gl projects them, in the order the path runs, from 0 at each path's start: as
 * MapLibre GL JS measures a line's distance from the start of the line within its tile. The
 * common units of a globe and of a projected view have other sizes, so there the distances are
 * those of the Web Mercator positions. Padding and joint vertices get 0.
 *
 * Read the props from the path, not from the layer that adds the attribute: deck.gl makes a new
 * layer object for each change of the props, and keeps the attribute.
 *
 * WebGL2 guarantees 16 vertex attributes, and a `PathLayer` with an offset, dashes and a gradient
 * uses all of them: the values of a segment that an extension can compute on the CPU go in one such
 * attribute.
 */
export function createSegmentAttributeUpdate(
  getValues: (distances: SegmentDistances, row: PathRow) => number[]
) {
  return function update(
    this: Layer,
    attribute: Attribute,
    {startRow, endRow}: {startRow: number; endRow: number}
  ): void {
    const tesselator = (this.state as any)?.pathTesselator;
    const vertexStarts = tesselator?.vertexStarts as number[] | undefined;
    const positions = tesselator?.get?.('positions') as ArrayLike<number> | null | undefined;
    const output = attribute.value as Float32Array;
    const {size} = attribute;
    if (!vertexStarts || !positions || typeof tesselator.getPathSegmentIndices !== 'function') {
      return;
    }
    attribute.startIndices = vertexStarts;
    const firstRow = Math.max(0, startRow);
    const lastRow = Math.min(endRow, vertexStarts.length);
    const first = vertexStarts[firstRow] ?? 0;
    const last = vertexStarts[lastRow] ?? output.length / size;
    output.fill(0, first * size, last * size);

    const isGeographic = isGeographicViewport(this.context.viewport);
    // In a projected view, the positions are in the coordinate reference system of the view: deck.gl
    // or the projection worker converted them.
    const {packedCrs} = this.state as {packedCrs?: CRSDescriptor | null};
    const toLngLat = packedCrs && packedCrs.signature !== 'WGS84' ? packedCrs.converter.WGS84.to : null;
    const project = (position: number[]) =>
      isGeographic
        ? lngLatToMercatorWorld(position)
        : this.projectPosition(position, {autoOffset: false});
    const projectVertex = (index: number) => {
      const position = [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2] || 0];
      return project(toLngLat ? toLngLat(position) : position);
    };
    const {globeTile} = this.props as {globeTile?: [x: number, y: number, z: number]};
    const starts: number[] = [];
    const ends: number[] = [];
    const {iterable, objectInfo} = createIterable(this.props.data, firstRow, lastRow);
    let row = firstRow;
    for (const object of iterable) {
      objectInfo.index++;
      const segments: number[] = tesselator.getPathSegmentIndices(row++);
      starts.length = 0;
      ends.length = 0;
      let distance = 0;
      let previous = -2;
      let previousEnd: number[] | null = null;
      for (const segment of segments) {
        const a = segment === previous + 1 && previousEnd ? previousEnd : projectVertex(segment);
        const b = projectVertex(segment + 1);
        starts.push(distance);
        distance += Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] || 0) - (a[2] || 0));
        ends.push(distance);
        previous = segment;
        previousEnd = b;
      }
      const phase = segments.length ? getRingPhase(object, project, globeTile?.[2]) : 0;
      segments.forEach((segment, index) => {
        const values = getValues(
          {start: starts[index], end: ends[index], length: distance, phase},
          {object, objectInfo, props: this.props}
        );
        output.set(values, segment * size);
      });
      if (row >= lastRow) {
        break;
      }
    }
  };
}
