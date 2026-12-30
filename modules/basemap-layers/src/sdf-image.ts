// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The convention of the style specification for the SDF images of a sprite, as MapLibre GL JS reads
 * it: the image's alpha channel holds the signed distance to the shape's edge, with the edge at
 * `SDF_ICON_EDGE` (192 / 256), and the distance falls by `1 / SDF_ICON_PIXELS` per pixel of the
 * image drawn at `icon-size` 1.
 */
export const SDF_ICON_EDGE = 0.75;

/** Image pixels of distance per unit of the alpha channel, see {@link SDF_ICON_EDGE}. */
export const SDF_ICON_PIXELS = 8;
