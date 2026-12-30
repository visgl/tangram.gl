// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {ClipExtension, type ClipExtensionProps} from '@deck.gl/extensions';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';
import type {GlobeTile} from './globe-tile-clip-extension';
import {MERCATOR_WORLD_SIZE} from './projected-viewport';
import type {TileCovers} from './tile-covers';

// The `polygon` of deck.gl's `clip` module is the outline of the clip area in a custom projection. The
// tiles of a map are rectangles, `clip.bounds`, so these shaders have the covers of the tile in it, and
// their number in `polygonSize`. As in the tile, the west and south edges of a cover are part of it.
const GLSL = /* glsl */ `\
bool tileClip_isInBox(vec2 position, vec4 box) {
  return all(greaterThanEqual(position, box.xy)) && all(lessThan(position, box.zw));
}

/** Whether the map draws a tile of a higher zoom level at a position. */
bool tileClip_isCovered(vec2 position) {
  for (int i = 0; i < int(clip.polygonSize); i++) {
    if (tileClip_isInBox(position, clip.polygon[i])) {
      return true;
    }
  }
  return false;
}

bool tileClip_isInTile(vec2 position) {
  // Take the copy of the world nearest to the tile.
  if (clip.worldWidth > 0.0) {
    float middle = 0.5 * (clip.bounds.x + clip.bounds.z);
    position.x -= clip.worldWidth * floor((position.x - middle) / clip.worldWidth + 0.5);
  }
  return tileClip_isInBox(position, clip.bounds) && !tileClip_isCovered(position);
}
`;

const WGSL = /* wgsl */ `\
fn tileClip_isInBox(position: vec2<f32>, box: vec4<f32>) -> bool {
  return all(position >= box.xy) && all(position < box.zw);
}

fn tileClip_isCovered(position: vec2<f32>) -> bool {
  for (var i = 0; i < i32(clip.polygonSize); i++) {
    if (tileClip_isInBox(position, clip.polygon[i])) {
      return true;
    }
  }
  return false;
}

fn tileClip_isInTile(coordinates: vec2<f32>) -> bool {
  var position = coordinates;
  if (clip.worldWidth > 0.0) {
    let middle = 0.5 * (clip.bounds.x + clip.bounds.z);
    position.x -= clip.worldWidth * floor((position.x - middle) / clip.worldWidth + 0.5);
  }
  return tileClip_isInBox(position, clip.bounds) && !tileClip_isCovered(position);
}
`;

const tileClipModule: ShaderModule = {name: 'tileClip', vs: GLSL, fs: GLSL, source: WGSL};

type Box = [minX: number, minY: number, maxX: number, maxY: number];

/** The props of `TileClipExtension`. */
export type TileClipExtensionProps = ClipExtensionProps & {
  /** The tiles that a view draws over the tile of the layer. */
  tileCovers?: TileCovers | null;
  /** On a globe, the tile of the layer. */
  globeTile?: GlobeTile | null;
};

/** A box that has all longitudes and latitudes. */
const EVERYWHERE: Box = [-1000, -1000, 1000, 1000];

/** The covers over the tiles of a layer, in the coordinates that its shader compares. */
function getCoverBoxes(
  layer: Layer<Required<TileClipExtensionProps>>,
  bounds: Readonly<Box>
): Box[] {
  const {tileCovers, globeTile, coordinateOrigin, modelMatrix} = layer.props;
  const size = globeTile ? MERCATOR_WORLD_SIZE / 2 ** globeTile[2] : (modelMatrix?.[0] ?? 1);
  const covers = tileCovers?.getCovers(layer.context.viewport.id, size / MERCATOR_WORLD_SIZE) ?? [];
  if (globeTile) {
    // The circle layer gives a point on an edge to one tile, as on a map: that in the south or in the east.
    // At the south and east edges of the world, that is the last tile.
    const getLongitude = (share: number) => (share === 1 ? 181 : 360 * share - 180);
    const getLatitude = (share: number) => {
      const latitude = (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * share)));
      // The shader includes the lower limit of a box. So take the next greater number of 32 bits.
      return share === 1 ? -90 : latitude + Math.max(1e-7 * Math.abs(latitude), 1e-30);
    };
    return covers.map(({west, north, east, south}) =>
      [getLongitude(west), getLatitude(south), getLongitude(east), getLatitude(north)]
    );
  }
  /** The distances of a point from the west and north edges of the tile, in tiles. */
  const getX = (share: number) => (share * MERCATOR_WORLD_SIZE - coordinateOrigin[0]) / size;
  const getY = (share: number) => (coordinateOrigin[1] - (1 - share) * MERCATOR_WORLD_SIZE) / size;
  const [left, , , top] = bounds;
  return covers.map(({west, north, east, south}) =>
    layer.state.clipByInstance
      ? [getX(west), getY(north), getX(east), getY(south)]
      : [
          left + getX(west) * size,
          top - getY(south) * size,
          left + getX(east) * size,
          top - getY(north) * size
        ]
  );
}

/**
 * Cuts the features of a vector tile at the edges of the tile, on a Web Mercator map, as deck.gl's
 * `ClipExtension` does. Also leaves out the parts where the map draws a tile of a higher zoom level (see
 * `TileCovers`). The position and the size of the tiles are the origin and the model matrix of the layer.
 *
 * On a globe, for layers of points that have one tile each. `GlobeTileClipExtension` cuts the others.
 */
export class TileClipExtension extends ClipExtension {
  static extensionName = 'ClipExtension';
  static defaultProps = {
    ...ClipExtension.defaultProps,
    tileCovers: {type: 'object', value: null, optional: true, compare: false},
    globeTile: {type: 'array', value: null, optional: true, compare: true}
  };

  getShaders(this: Layer<TileClipExtensionProps>): {plugins: ShaderPlugin[]} {
    const [{module, interStageVariables, injections}] = ClipExtension.prototype.getShaders.call(this)
      .plugins as ShaderPlugin[];
    return {
      plugins: [
        {name: 'clip', module},
        {
          name: 'tile-clip',
          module: tileClipModule,
          interStageVariables,
          injections: {
            ...injections,
            ...(this.state.clipByInstance
              ? {
                  'glsl:vs:DECKGL_FILTER_GL_POSITION':
                    'clip_isVisible = float(tileClip_isInTile(geometry.worldPosition.xy));',
                  'wgsl:vs:DECKGL_FILTER_GL_POSITION':
                    'clip_isVisible = select(0.0, 1.0, tileClip_isInTile(geometry.worldPosition.xy));'
                }
              : {
                  'glsl:fs:DECKGL_FILTER_COLOR': 'if (!tileClip_isInTile(clip_commonPosition)) discard;',
                  'wgsl:fs:DECKGL_FILTER_COLOR':
                    'if (!tileClip_isInTile(clip_commonPosition)) { discard; }'
                })
          }
        }
      ]
    };
  }

  getAggregationShaderProps(
    this: Layer<Required<TileClipExtensionProps>>
  ): ReturnType<ClipExtension['getAggregationShaderProps']> {
    const {clip} = ClipExtension.prototype.getAggregationShaderProps.call(this);
    if (this.props.globeTile) {
      clip.bounds = EVERYWHERE;
    }
    const polygon = getCoverBoxes(this, clip.bounds);
    return {clip: polygon.length ? {...clip, polygon, polygonSize: polygon.length} : clip};
  }
}
