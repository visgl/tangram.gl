// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {_deepEqual as deepEqual, createIterable} from '@deck.gl/core';
import type {Attribute, Layer, UpdateParameters} from '@deck.gl/core';
import {getFlatPositionProjector, wrapWorld} from './flat-positions';
import {isGlobeViewport} from './is-globe-viewport';

/** The distances of one rendered segment of a path, in units of flat common space. */
export type SegmentDistances = {
  /** From the start of the path to the segment's start. */
  start: number;
  /** From the start of the path to the segment's end. */
  end: number;
  /** The path's length. */
  length: number;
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
 * An attribute `update` for a `PathLayer` that writes `size` values per rendered segment, from
 * `getValues` given the segment's distances and its path. The distances are measured
 * between the positions as deck.gl projects them, on a globe in Web Mercator, in the order the path
 * runs, from 0 at each path's start: as MapLibre GL JS measures a line's distance from the start of
 * the line within its tile. Padding and joint vertices get 0.
 *
 * Read the props from the path, not from the layer that adds the attribute: deck.gl makes a new
 * layer object for each change of the props, and keeps the attribute.
 *
 * WebGL2 guarantees 16 vertex attributes, and a `PathLayer` with dashes and offsets uses all of
 * them: each value of a segment that a layer can compute on the CPU goes in one such attribute.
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

    const project = getFlatPositionProjector(this);
    const isGlobe = isGlobeViewport(this.context.viewport);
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
        const a =
          segment === previous + 1 && previousEnd ? previousEnd : project(positions, segment);
        const b = project(positions, segment + 1);
        const dx = b[0] - a[0];
        starts.push(distance);
        distance += Math.hypot(isGlobe ? wrapWorld(dx) : dx, b[1] - a[1], (b[2] || 0) - (a[2] || 0));
        ends.push(distance);
        previous = segment;
        previousEnd = b;
      }
      segments.forEach((segment, index) => {
        const values = getValues(
          {start: starts[index], end: ends[index], length: distance},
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
