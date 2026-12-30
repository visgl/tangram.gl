// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import type {ShaderModule} from '@luma.gl/shaders';

/** The size of the world in the common space of a map. */
const WORLD_SIZE = 512;

/** A copy of the world that a `MapView` with `repeat` shows. */
export type WorldCopy = {
  /** The number of worlds from the copy of longitudes -180 to 180, positive to the east. */
  offset: number;
  /** The viewport that deck.gl draws the copy with. */
  viewport: Viewport;
};

const worldCopies = new WeakMap<Viewport, WorldCopy[]>();

/**
 * The copies of the world in `viewport`, from west to east, in the order that deck.gl draws them.
 * A view that does not repeat the world has one.
 */
export function getWorldCopies(viewport: Viewport): WorldCopy[] {
  let copies = worldCopies.get(viewport);
  if (!copies) {
    copies = (viewport.subViewports || [viewport]).map(copy => ({
      offset: copy === viewport ? 0 : getWorldOffset(viewport, copy),
      viewport: copy
    }));
    worldCopies.set(viewport, copies);
  }
  return copies;
}

/** The offset of the copy that `copy` draws: the center of the view has another longitude in it. */
function getWorldOffset(viewport: Viewport, copy: Viewport): number {
  const center = [viewport.width / 2, viewport.height / 2];
  return Math.round((viewport.unproject(center)[0] - copy.unproject(center)[0]) / 360);
}

/**
 * The number of worlds that the longitude of a repeated map jumped to the east between two views: a
 * map that moves east over longitude 180 continues at -180. The copy at `offset` in `viewport` is
 * the copy at `offset - getWorldJump(previous, viewport)` in `previous`.
 */
export function getWorldJump(previous: Viewport | null, viewport: Viewport): number {
  if (!previous?.subViewports || !viewport.subViewports) {
    return 0;
  }
  const {longitude} = viewport as {longitude?: number};
  const {longitude: before} = previous as {longitude?: number};
  return Math.round(((longitude ?? 0) - (before ?? 0)) / 360) || 0;
}

/**
 * The line on the screen where the world of `viewport` ends in the east, at longitude 180. With the
 * result `[a, b, c]`, the distance of a point to the line is `a * x + b * y + c`, in pixels. It is
 * above 0 in the next copy of the world. In a pitched view, this is true for points below the
 * horizon.
 */
export function getEastEdge(viewport: Viewport): [number, number, number] {
  const m = viewport.pixelProjectionMatrix;
  // The ground on the screen is `(x, y, w)`. The edge is the line through one of its points and the
  // direction of its other points.
  const [x, y, w] = [0, 1, 3].map(i => WORLD_SIZE * m[i] + m[i + 12]);
  const [dx, dy, dw] = [m[4], m[5], m[7]];
  const [a, b, c] = [y * dw - w * dy, w * dx - x * dw, x * dy - y * dx];
  // The side of the next copy: that of the direction to the east.
  const isEastPositive = m[0] * a + m[1] * b + m[3] * c > 0;
  const scale = (isEastPositive ? 1 : -1) / Math.hypot(a, b);
  return [a * scale, b * scale, c * scale];
}

/**
 * Moves symbols from one copy of the world to the next. `worldCopy_getPosition` gives the longitude
 * and latitude at which the shaders of a symbol draw its anchor. `LabelPlacementExtension` sets
 * `worldCopy_offset`, in degrees, for a symbol that a copy of the world draws for the copy to the
 * west (see `LabelPlacement`). `geometry.worldPosition` stays the place of the symbol in the data.
 *
 * The anchor moves before the projection. After it, 32 bits do not hold the distance of one world
 * at a high zoom: each corner of the symbol would move by another distance.
 */
export const worldCopyModule = {
  name: 'worldCopy',
  vs: /* glsl */ `\
float worldCopy_offset = 0.0;

vec3 worldCopy_getPosition(vec3 anchor) {
  return vec3(anchor.x + worldCopy_offset, anchor.yz);
}
`,
  source: /* wgsl */ `\
var<private> worldCopy_offset: f32 = 0.0;

fn worldCopy_getPosition(anchor: vec3<f32>) -> vec3<f32> {
  return vec3<f32>(anchor.x + worldCopy_offset, anchor.yz);
}
`
} as const satisfies ShaderModule;

/** The `worldCopy_offset` of a symbol of the copy to the west. */
export const WEST_COPY_OFFSET = '-360.0';

/** The uses of the anchor to project it: neither its declaration nor `geometry.worldPosition`. */
const PROJECTED_ANCHORS = /([(\s])((?:\w+\.)?instancePositions)(?=,)/g;

/** The shaders of a deck.gl layer with an anchor for each instance, with `worldCopyModule`. */
export function withWorldCopies<ShadersT extends {vs: string; source?: string; modules: any[]}>(
  shaders: ShadersT
): ShadersT {
  const moveAnchors = (shader: string) =>
    shader.replace(PROJECTED_ANCHORS, '$1worldCopy_getPosition($2)');
  return {
    ...shaders,
    vs: moveAnchors(shaders.vs),
    ...(shaders.source ? {source: moveAnchors(shaders.source)} : {}),
    modules: [...shaders.modules, worldCopyModule]
  };
}
