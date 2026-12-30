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

/**
 * The viewport to use in `shouldUpdateState`. deck.gl asks `shouldUpdateState` before `_update` puts
 * the viewport of the layer in the context. After a change of the views, the context then has the
 * first view of the deck, also for a layer that a `layerFilter` draws only in another view.
 *
 * deck.gl sets `internalState.viewport` before the first update, also for sublayers: it is the first
 * view that the `layerFilter` keeps for the topmost parent. deck.gl replaces it when this view
 * changes, and sets it again when a pass draws the layer in its first view. It is not set when the
 * filter keeps no view. `_update` then uses the viewport of the context too.
 */
export function getUpdateViewport(layer: Layer, context: {viewport: Viewport}): Viewport {
  return layer.internalState?.viewport ?? context.viewport;
}
