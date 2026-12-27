// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

declare module 'earcut' {
  interface EarcutFunction {
    /** The corners of the triangles of a polygon, as indices into its positions. */
    (vertices: ArrayLike<number>, holes?: ArrayLike<number> | null, dimensions?: number): number[];
    flatten(data: number[][][]): {vertices: number[]; holes: number[]; dimensions: number};
  }

  const earcut: EarcutFunction;
  export default earcut;
}
