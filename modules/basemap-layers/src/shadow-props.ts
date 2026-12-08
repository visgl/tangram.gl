// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Adds the shadow props of a composite layer to the props of one of its sublayers. deck.gl's
 * `getSubLayerProps` does not forward `shadowEnabled`, and the shadow pass reads it on each drawn
 * layer, so a composite with `shadowEnabled: false` would otherwise still cast. `extrusionLighting`
 * reaches the tile sublayers the same way (see `getSubLayerBaseProps`).
 */
export function forwardShadowProps<T extends Record<string, any>>(
  layerProps: {shadowEnabled?: boolean; extrusionLighting?: string},
  subLayerProps: T
): T {
  if (layerProps.shadowEnabled === false) {
    (subLayerProps as Record<string, any>).shadowEnabled = false;
  }
  if (layerProps.extrusionLighting === 'deck') {
    (subLayerProps as Record<string, any>).extrusionLighting = 'deck';
  }
  return subLayerProps;
}
