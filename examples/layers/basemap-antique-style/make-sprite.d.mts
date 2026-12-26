// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** The pattern drawings: `draw` returns the layers of a pixel as `[rgb, alpha]` pairs. */
export const IMAGES: Record<
  string,
  {size: number; draw: (x: number, y: number, scale: number) => [number[], number][]}
>;
