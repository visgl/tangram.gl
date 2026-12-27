// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Whether a composite layer skips the sublayer that `context` draws, in deck.gl's shadow pass.
 * deck.gl reads `shadowEnabled` only on the layers that draw, and does not forward it to
 * sublayers, so a composite sublayer with `shadowEnabled: false` would still cast through its own
 * sublayers. `filterSubLayer` runs for every parent of a drawn layer, with its direct child as
 * `context.layer`, so a parent that skips that child skips all of the child's sublayers.
 */
export function shouldSkipShadowCaster(context: {renderPass?: string; layer: {props: object}}): boolean {
  const {shadowEnabled} = context.layer.props as {shadowEnabled?: boolean};
  return context.renderPass === 'shadow' && shadowEnabled === false;
}

/**
 * `sublayerProps` with `shadowEnabled: false` when `owner` has it, for a composite whose
 * sublayers must not cast deck.gl shadows. deck.gl keeps the parent links of a composite's
 * reused sublayers until the composite updates, so `shouldSkipShadowCaster` can read a parent from
 * before a prop change. A `shadowEnabled` on the drawn layers is read by the shadow pass itself.
 */
export function withShadowEnabled<T extends object>(
  sublayerProps: T,
  owner: {props: object}
): T & {shadowEnabled?: false} {
  const {shadowEnabled} = owner.props as {shadowEnabled?: boolean};
  return shadowEnabled === false ? {...sublayerProps, shadowEnabled: false} : sublayerProps;
}
