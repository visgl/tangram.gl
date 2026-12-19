// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The layer that a tile's `renderSubLayers` made for a style layer. `StyledMVTLayer` puts the
 * one drawing layer of a `StyledGeoJsonLayer` in the tree in its place. That drawing layer keeps
 * the `StyledGeoJsonLayer` as its parent.
 */
export function getStyleSubLayer<T>(layer: T): T {
  const parent = (layer as {parent?: {constructor: {layerName?: string}} | null} | null)?.parent;
  return parent?.constructor.layerName === 'StyledGeoJsonLayer' ? (parent as T) : layer;
}

/** The layers of `getStyleSubLayer`, in tree order, each once. */
export function getStyleSubLayers<T>(layers: readonly T[]): T[] {
  return [...new Set(layers.map(getStyleSubLayer))];
}
