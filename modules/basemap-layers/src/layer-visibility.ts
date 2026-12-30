// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {CompositeLayer, Layer, Viewport} from '@deck.gl/core';

/**
 * Whether deck.gl draws a layer in a view, as its layers pass decides: the layer and its parents are
 * `visible`, each parent's `filterSubLayer` keeps it, and the deck's `layerFilter` keeps the topmost
 * parent.
 */
export function isLayerDrawnIn(layer: Layer, viewport: Viewport): boolean {
  if (!layer.props.visible) {
    return false;
  }
  // As deck.gl's screen pass asks.
  const context = {layer, viewport, isPicking: false, renderPass: 'screen'};
  for (let {parent} = layer; parent; {parent} = parent) {
    if (!parent.props.visible || !(parent as CompositeLayer).filterSubLayer(context)) {
      return false;
    }
    context.layer = parent;
  }
  const layerFilter = layer.context?.deck?.props.layerFilter;
  return layerFilter ? layerFilter(context) : true;
}

/** Whether deck.gl draws a layer in one or more of its views. */
export function isLayerDrawn(layer: Layer): boolean {
  const {deck, viewport} = layer.context;
  return (deck?.getViewports() ?? [viewport]).some(view => isLayerDrawnIn(layer, view));
}
