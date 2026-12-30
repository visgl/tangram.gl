// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {isGlobeViewport} from './is-globe-viewport';
import {lngLatToMercatorWorld, MERCATOR_WORLD_SIZE} from './projected-viewport';

/** Projects vertex `index` of a flat array of 3D positions to flat common space. */
export type FlatPositionProjector = (positions: ArrayLike<number>, index: number) => number[];

/**
 * A layer's projection of its tessellated positions to the flat common space that the images of a
 * pattern are placed in: the view's common space on a map and in a projected view, and Web Mercator
 * on a globe, as `FillPatternExtension` places the pattern of a fill. With `isMercator`, it is Web
 * Mercator in a projected view too.
 */
export function getFlatPositionProjector(
  layer: Layer,
  isMercator = isGlobeViewport(layer.context.viewport)
): FlatPositionProjector {
  const {viewport} = layer.context;
  const {preproject, packedCrs} = layer.state as {preproject?: unknown; packedCrs?: any};
  const toCommon = (positions: ArrayLike<number>, index: number): number[] => {
    const position = [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2] || 0];
    // In a projected view, deck.gl converts the positions to the coordinate reference system of the
    // view before it tessellates them.
    return preproject
      ? (viewport as any).projectPosition(position, {sourceCrs: packedCrs})
      : layer.projectPosition(position, {viewport, autoOffset: false});
  };
  if (!isMercator) {
    return toCommon;
  }
  return (positions, index) =>
    lngLatToMercatorWorld(viewport.unprojectPosition(toCommon(positions, index)));
}

/**
 * An x difference in flat common space the short way round the world. On a globe, x comes from a
 * longitude that jumps from 180 to -180 degrees.
 */
export function wrapWorld(dx: number): number {
  return dx - MERCATOR_WORLD_SIZE * Math.round(dx / MERCATOR_WORLD_SIZE);
}
