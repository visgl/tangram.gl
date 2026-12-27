// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import {ClipExtension} from '@deck.gl/extensions';
import type {ShaderPlugin} from '@luma.gl/shaders';

/** Limit the number of active and retired ranges per shared path layer. */
export const PATH_TILE_LIMIT = 8;

// The paint input also carries the tile offset and visibility for each path.
// This leaves all dashed path layouts within the 16 guaranteed vertex inputs.
class PathRangeClip extends ClipExtension {
  static extensionName = 'PathRangeClip';
  static defaultProps = {
    ...ClipExtension.defaultProps,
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

  getShaders(this: Layer) {
    const base = ClipExtension.prototype.getShaders.call(this).plugins[0];
    const injections = base.injections;
    if (!injections || Array.isArray(injections)) throw new Error('Missing map clip hooks');
    const clip: ShaderPlugin = {
      ...base,
      name: 'path-range-clip',
      ...(!('zoomPaint' in this.props && this.props.zoomPaint)
        ? {vertexInputs: {instancePathTile: 'vec4<f32>' as const}} : {}),
      // GLSL interpolates the tile bounds. A WebGPU path can need all 16 inter-stage locations,
      // so WGSL moves the position into the tile instead and tests it against the clip bounds.
      // A hidden path takes a position outside every tile.
      interStageVariables: this.context.device.type === 'webgpu'
        ? base.interStageVariables
        : {...base.interStageVariables, tileBox: {type: 'vec4<f32>', interpolation: 'flat'}},
      injections: {
        'glsl:vs:DECKGL_FILTER_GL_POSITION': injections['glsl:vs:DECKGL_FILTER_GL_POSITION'] + `
          tileBox = instancePathTile.w > 0.0 ? clip.bounds + instancePathTile.yzyz : vec4(0.0);`,
        'wgsl:vs:DECKGL_FILTER_GL_POSITION': injections['wgsl:vs:DECKGL_FILTER_GL_POSITION'] + `
          clip_commonPosition = select(vec2<f32>(-1.0e30), clip_commonPosition - instancePathTile.yz, instancePathTile.w > 0.0);`,
        'glsl:fs:DECKGL_FILTER_COLOR': 'if (any(lessThan(clip_commonPosition, tileBox.xy)) || any(greaterThanEqual(clip_commonPosition, tileBox.zw))) discard;',
        'wgsl:fs:DECKGL_FILTER_COLOR': 'if (any(clip_commonPosition < clip.bounds.xy) || any(clip_commonPosition >= clip.bounds.zw)) { discard; }'
      }
    };
    return {plugins: [clip]};
  }
}

export const pathRangeClip = new PathRangeClip();
