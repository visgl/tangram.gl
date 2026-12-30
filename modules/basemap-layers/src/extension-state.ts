// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Attribute, Layer, LayerExtension} from '@deck.gl/core';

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

/** The names that attributes can have as the vertex inputs of a shader. */
export function getInputNames(attributes: Attribute[]): string[] {
  return attributes.flatMap(({id, settings, doublePrecision}) => {
    const names = [id, ...Object.keys(settings.shaderAttributes ?? {})];
    return doublePrecision ? names.flatMap(name => [name, `${name}64Low`]) : names;
  });
}

/**
 * Counts the vertex inputs that the shaders of the other extensions of a layer declare. An extension can
 * also have attributes that these shaders do not read, as a `DataFilterExtension` that counts the items.
 */
export function countOtherExtensionInputs(layer: Layer, extension: LayerExtension): number {
  const others = layer.props.extensions.filter(other => other !== extension);
  const shaders = JSON.stringify(others.map(other => other.getShaders.call(layer, other)));
  // GLSL code declares an input, or the `vertexInputs` of a plugin have it.
  const isDeclared = (name: string) =>
    new RegExp(`in\\s+(?:\\w+\\s+)+${name}\\s*;|"${name}":`).test(shaders);
  const attributes = Object.values(layer.getAttributeManager()!.getAttributes());
  return [...new Set(getInputNames(attributes))].filter(isDeclared).length;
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
