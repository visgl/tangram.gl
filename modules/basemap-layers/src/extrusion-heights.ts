// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import {Tileset2D} from '@loaders.gl/tiles/tileset-2d';
import {type CullRect, getGlobeTileBend, type TileBounds, transform} from './circle-culling';
import {isGlobeViewport} from './is-globe-viewport';

/**
 * The heights in meters for which the tiles of extrusions are selected and picked. In a pitched view, a
 * building can cover the ground of another tile while the ground of its own tile is outside the screen.
 * Its height is not known before its tile loads. MapLibre GL JS also assumes 500 meters for a feature.
 */
export const EXTRUSION_HEIGHTS: [number, number] = [0, 500];

/**
 * The tileset of a vector source. It selects the tiles of each view for its `zRange` option, which
 * loaders.gl does not read. All tile layers of a source then select the same tiles. With the `zRange`
 * prop of the tile layers in its place, a pick would also test their flat sublayers at these heights.
 */
export class VectorSourceTileset<DataT = any> extends Tileset2D<DataT, Viewport> {
  getTileIndices(
    options: Parameters<Tileset2D<DataT, Viewport>['getTileIndices']>[0]
  ): ReturnType<Tileset2D<DataT, Viewport>['getTileIndices']> {
    return super.getTileIndices({...options, zRange: this.opts.zRange});
  }
}

/**
 * Whether an extrusion of a tile can show in `cullRect`, the rectangle of a pick: the rays of the
 * rectangle, from the near to the far plane of the view, cross the box around the space above the tile.
 * The camera can be lower than the greatest height, and the rectangle can be above the horizon.
 */
export function isExtrusionTileInCullRect(viewport: Viewport, cullRect: CullRect, tile: TileBounds): boolean {
  const {west, south, east, north} = tile;
  // A repeated map draws each tile in the views of all copies of the world.
  const views = (viewport as {subViewports?: Viewport[] | null}).subViewports || [viewport];
  return views.some(view => {
    const tileCorners = EXTRUSION_HEIGHTS.flatMap(height =>
      [[west, south], [east, south], [west, north], [east, north]].map(([longitude, latitude]) =>
        view.projectPosition([longitude, latitude, height])
      )
    );
    const bend = isGlobeViewport(view) ? getGlobeTileBend(tile, Math.hypot(...tileCorners[0])) : 0;
    const [nearCorners, farCorners] = [-1, 1].map(depth =>
      [[0, 0], [1, 0], [0, 1], [1, 1]].map(([right, bottom]) => {
        const x = cullRect.x - view.x + right * cullRect.width;
        const y = cullRect.y - view.y + bottom * cullRect.height;
        const [X, Y, Z, w] = transform(view.pixelUnprojectionMatrix, [x, y, depth]);
        return [X / w, Y / w, Z / w];
      })
    );
    // The part of the rays that can be in the box: 0 is at the near plane and 1 at the far plane.
    let start = 0;
    let end = 1;
    /** Keeps the part where a distance, `near` and `far` at the two planes, is not more than 0. */
    const clip = (near: number, far: number) => {
      if (near > 0) {
        start = far < near ? Math.max(start, near / (near - far)) : Infinity;
      } else if (far > 0) {
        end = Math.min(end, near / (near - far));
      }
    };
    for (const axis of [0, 1, 2]) {
      const [box, near, far] = [tileCorners, nearCorners, farCorners].map(points => {
        const values = points.map(point => point[axis]);
        return {min: Math.min(...values), max: Math.max(...values)};
      });
      clip(near.min - box.max - bend, far.min - box.max - bend);
      clip(box.min - near.max - bend, box.min - far.max - bend);
    }
    return start <= end;
  });
}
