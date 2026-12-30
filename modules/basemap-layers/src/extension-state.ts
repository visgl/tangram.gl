// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer, LayerExtension} from '@deck.gl/core';

type ExtensionState = {
  /** The names of the attributes that the layer class adds itself. */
  ownAttributes?: ReadonlySet<string>;
  /** The extensions that added the other attributes. */
  startedExtensions?: LayerExtension[];
};

/** The part of an `AttributeManager` that animates attributes. deck.gl does not make it public. */
type TransitionState = {attributeTransitionManager?: {finalize: () => void}};

/** Records the attributes of a layer class. Call it at the end of `initializeState`. */
export function recordOwnAttributes(layer: Layer): void {
  const state = layer.state as ExtensionState;
  state.ownAttributes = new Set(Object.keys(layer.getAttributeManager()?.getAttributes() ?? {}));
  state.startedExtensions = layer.props.extensions;
}

/**
 * Starts the extensions of a layer again when an edit has given it others. Call it at the start of
 * `updateState`, before the layer class makes its model for the new extensions.
 *
 * deck.gl keeps a layer while its id stays the same, and calls `initializeState` of its extensions
 * only when it is new. An extension that a style edit adds then has no attributes. The attributes
 * of a removed extension stay, and their update fails, as their accessors are no longer props.
 */
export function updateExtensionState(layer: Layer): void {
  const state = layer.state as ExtensionState;
  const {ownAttributes, startedExtensions} = state;
  const {extensions} = layer.props;
  if (!ownAttributes || !startedExtensions || startedExtensions === extensions) {
    return;
  }
  state.startedExtensions = extensions;
  const isSame =
    startedExtensions.length === extensions.length &&
    startedExtensions.every((extension, index) => extension.equals(extensions[index]));
  if (isSame) {
    return;
  }
  for (const extension of startedExtensions) {
    extension.finalizeState.call(layer, layer.context, extension);
  }
  const attributeManager = layer.getAttributeManager();
  // A transition keeps the attribute that it started with, also when a new one has the same name.
  (attributeManager as TransitionState | null)?.attributeTransitionManager?.finalize();
  attributeManager?.remove(
    Object.keys(attributeManager.getAttributes()).filter(name => !ownAttributes.has(name))
  );
  for (const extension of extensions) {
    extension.initializeState.call(layer, layer.context, extension);
  }
  // Some extensions, such as `DataFilterExtension`, make a part of their state for new data only.
  layer.setChangeFlags({dataChanged: 'extensions started'});
}
