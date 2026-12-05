// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

declare module 'earcut' {
  /** The corners of the triangles of a polygon, as indices into its positions. */
  export default function earcut(
    positions: ArrayLike<number>,
    holeIndices?: ArrayLike<number> | null,
    dimensions?: number
  ): number[];
}
