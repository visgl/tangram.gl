// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * The most rings of one polygon that a fill draws: the outer ring and the largest holes. MapLibre
 * GL JS has the same limit (`EARCUT_MAX_RINGS`) and also keeps the largest holes, but in no fixed
 * order. earcut slows down with the count of holes. A tile can hold a polygon with thousands of
 * them, such as a forest with its lakes, which takes seconds to triangulate.
 */
export const MAX_FILL_RINGS = 500;

const fillRings = new WeakMap<number[][][], number[][][]>();

/** The area of a ring, without its sign. */
function getRingArea(ring: number[][]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j][0] - ring[i][0]) * (ring[j][1] + ring[i][1]);
  }
  return Math.abs(sum) / 2;
}

/**
 * The rings of a polygon that its fill triangulates: all of them up to `MAX_FILL_RINGS`, else the
 * outer ring and the `MAX_FILL_RINGS - 1` largest holes, in their order. The result is kept per
 * rings array, so that each update gets the same rings.
 */
export function getFillRings(rings: number[][][]): number[][][] {
  if (rings.length <= MAX_FILL_RINGS) {
    return rings;
  }
  let result = fillRings.get(rings);
  if (!result) {
    const holes = rings.slice(1).map((ring, index) => ({index, area: getRingArea(ring)}));
    holes.sort((a, b) => b.area - a.area);
    const kept = holes
      .slice(0, MAX_FILL_RINGS - 1)
      .map(hole => hole.index)
      .sort((a, b) => a - b);
    result = [rings[0], ...kept.map(index => rings[index + 1])];
    fillRings.set(rings, result);
  }
  return result;
}

/** A row of a `GeoJsonLayer` sublayer: one polygon, or one ring as a line string. */
type GeometryRow = {geometry: {coordinates: any}};

/**
 * The outline rows of a fill without the rings that `getFillRings` leaves out of its polygons. As
 * in MapLibre GL JS, the fill outlines only the rings that it draws. Returns `outlineRows` itself
 * when no polygon has too many rings.
 */
export function getFillOutlineRows<T extends GeometryRow>(
  outlineRows: T[],
  polygonRows: GeometryRow[]
): T[] {
  const dropped = new Set<number[][]>();
  for (const row of polygonRows) {
    const rings: number[][][] = row.geometry.coordinates;
    if (rings.length > MAX_FILL_RINGS) {
      const kept = new Set(getFillRings(rings));
      for (const ring of rings) {
        if (!kept.has(ring)) {
          dropped.add(ring);
        }
      }
    }
  }
  return dropped.size > 0
    ? outlineRows.filter(row => !dropped.has(row.geometry.coordinates))
    : outlineRows;
}
