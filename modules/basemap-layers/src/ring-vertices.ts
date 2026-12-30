// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/** The last vertex of the original ring, by a copy of the ring with more vertices. */
const lastVertices = new WeakMap<number[][], number[]>();

/**
 * The last vertex of a closed ring before the position that closes it. The vertices that a ring got
 * only to draw it do not count (see `setLastVertex`).
 */
export function getLastVertex(ring: number[][]): number[] {
  const last = lastVertices.get(ring);
  if (last) {
    return last;
  }
  let index = ring.length - 1;
  const [x, y] = ring[index];
  while (index > 0 && ring[index][0] === x && ring[index][1] === y) {
    index--;
  }
  return ring[index];
}

/** Records what `getLastVertex` returns for a ring whose last segment got more vertices. */
export function setLastVertex(ring: number[][], vertex: number[]): void {
  lastVertices.set(ring, vertex);
}
