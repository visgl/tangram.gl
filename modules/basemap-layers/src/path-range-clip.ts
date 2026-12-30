// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {TileClipExtension} from './tile-clip-extension';

/** Limit the number of active and retired ranges per shared path layer. */
export const PATH_TILE_LIMIT = 8;

// The paint input also carries the tile offset and visibility for each path.
// This leaves all dashed path layouts within the 16 guaranteed vertex inputs.
class PathRangeClip extends TileClipExtension {
  static extensionName = 'PathRangeClip';
  static defaultProps = {
    ...TileClipExtension.defaultProps,
    getPathTile: {type: 'accessor', value: [0, 0, 0, 0]}
  };

  // A constant WebGPU fill can omit ZoomPaintExtension. Bind its tile data here.
  initializeState(this: Layer) {
    if (!('zoomPaint' in this.props && this.props.zoomPaint)) {
      this.getAttributeManager()?.add({
        instancePathTile: {size: 4, stepMode: 'vertex', accessor: 'getPathTile'}
      });
    }
  }

  getShaders(this: Layer): {plugins: ShaderPlugin[]} {
    const {plugins} = TileClipExtension.prototype.getShaders.call(this);
    const base = plugins[plugins.length - 1];
    const injections = base.injections;
    if (!injections || Array.isArray(injections)) throw new Error('Missing map clip hooks');
    const clip: ShaderPlugin = {
      ...base,
      name: 'path-range-clip',
      ...(!('zoomPaint' in this.props && this.props.zoomPaint)
        ? {vertexInputs: {instancePathTile: 'vec4<f32>' as const}} : {}),
      // GLSL interpolates the tile bounds. A WebGPU path can need all 16 inter-stage locations,
      // so WGSL moves the position into the tile instead and tests it against the clip bounds.
      // The other half of that location has the position on the map, for the covers of the tiles.
      // A hidden path takes a position outside every tile.
      interStageVariables: this.context.device.type === 'webgpu'
        ? {clip_commonPosition: {type: 'vec4<f32>'}}
        : {...base.interStageVariables, tileBox: {type: 'vec4<f32>', interpolation: 'flat'}},
      injections: {
        'glsl:vs:DECKGL_FILTER_GL_POSITION': injections['glsl:vs:DECKGL_FILTER_GL_POSITION'] + `
          tileBox = instancePathTile.w > 0.0 ? clip.bounds + instancePathTile.yzyz : vec4(0.0);`,
        'wgsl:vs:DECKGL_FILTER_GL_POSITION': `
          var mapPosition: vec2<f32>;
          {
            var clip_commonPosition: vec2<f32>;
            ${injections['wgsl:vs:DECKGL_FILTER_GL_POSITION']}
            mapPosition = clip_commonPosition;
          }
          let tilePosition = select(vec2<f32>(-1.0e30), mapPosition - instancePathTile.yz, instancePathTile.w > 0.0);
          clip_commonPosition = vec4<f32>(tilePosition, mapPosition);`,
        'glsl:fs:DECKGL_FILTER_COLOR': 'if (!tileClip_isInBox(clip_commonPosition, tileBox) || tileClip_isCovered(clip_commonPosition)) discard;',
        'wgsl:fs:DECKGL_FILTER_COLOR': 'if (!tileClip_isInBox(clip_commonPosition.xy, clip.bounds) || tileClip_isCovered(clip_commonPosition.zw)) { discard; }'
      }
    };
    return {plugins: [...plugins.slice(0, -1), clip]};
  }
}

export const pathRangeClip = new PathRangeClip();
