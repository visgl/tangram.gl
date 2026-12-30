// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {isPathLayer} from './line-path-style-extension';

/**
 * Makes a round join a miter when its miter is shorter than the round limit in `path.jointType` (see
 * `getPathShapeProps`), as MapLibre GL JS does.
 *
 * PathLayer draws a join with three vertices: the tip, the inner corner and the outer corner. The
 * position of each one, from the point of the path, gives the length of the miter in half widths:
 * - It is the ratio of the distance along the miter and the distance across the segment. At the outer
 *   corner, the second one is the longer one. At a cap, one of them is 0.
 * - At the tip and the inner corner, it is also the ratio of the whole distance and the one across the
 *   segment.
 *
 * The WebGL shader gives the three vertices the type of a miter. A WGSL hook cannot write the type.
 * But PathLayer cuts a join only where the position along the segment is past the ends of the
 * segment. So the WGSL moves this position to the end, after the other extensions read it.
 */
const LINE_ROUND_PLUGIN: ShaderPlugin = {
  name: 'lineRound',
  injections: [
    {
      stage: 'vertex',
      target: '#main-end',
      // Before PathStyleExtension maps the position across an offset path.
      order: -1,
      glsl: /* glsl */ `
  if (!path.billboard && path.jointType > 0.5) {
    vec2 lineRound_offset = abs(vec2(vPathPosition.x, vMiterLength));
    float lineRound_short = min(lineRound_offset.x, lineRound_offset.y);
    if (max(lineRound_offset.x, lineRound_offset.y) < path.jointType * lineRound_short) {
      vJointType = 0.0;
    }
  }
`
    },
    {
      stage: 'vertex',
      target: '#decl',
      wgsl: 'var<private> lineRound_isAtEnd: bool; var<private> lineRound_isMiter: bool;'
    },
    {
      stage: 'vertex',
      target: '#main-start',
      wgsl: 'lineRound_isAtEnd = attributes.positions.x > 0.0;'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_PATH_STYLE_COORDINATES',
      order: -1,
      wgsl: /* wgsl */ `
{
  let across = abs((*pathPosition).x);
  let along = (*pathPosition).y - select(0.0, *pathLength, lineRound_isAtEnd);
  lineRound_isMiter = path.billboard == 0 && path.jointType > 0.5 &&
    length(vec2<f32>(across, along)) < path.jointType * across;
}
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_PATH_STYLE_COORDINATES',
      order: 1,
      wgsl: /* wgsl */ `
lineRound_along = (*pathPosition).y;
if (lineRound_isMiter) {
  (*pathPosition).y = clamp((*pathPosition).y, 0.0, *pathLength);
}
`
    }
  ]
};

/**
 * On WebGPU, `LineBlurExtension` takes the direction of the line from the position along the segment
 * before the shader moves it.
 */
const LINE_ROUND_PLUGIN_WGSL: ShaderPlugin = {
  ...LINE_ROUND_PLUGIN,
  defines: {LINE_ROUND_ENABLED: true},
  interStageVariables: {lineRound_along: {type: 'f32'}}
};

/**
 * Draws a round join of a `PathLayer` as a miter when its miter is shorter than the round limit of the
 * line (see `getPathShapeProps`), as MapLibre GL JS draws `line-round-limit`. For paths without an
 * offset: `LineOffsetExtension` draws the joins of the others. `LineShapeExtension` bevels such a miter
 * beyond `line-miter-limit`, which only a round limit above the miter limit needs. Adds no vertex
 * attribute and no uniform buffer. The shader applies to non-billboard paths. On WebGL and
 * WebGPU.
 */
export class LineRoundLimitExtension extends LayerExtension {
  static extensionName = 'LineRoundLimitExtension';
  /** deck.gl compares `jointRounded` as a boolean: with this prop, it sees a change of the limit. */
  static defaultProps = {lineRoundLimit: 0};

  /** Install the shader on supported PathLayers. */
  getShaders(this: Layer) {
    if (!isPathLayer(this)) {
      return {};
    }
    const isWebGPU = this.context.device.type === 'webgpu';
    return {plugins: [isWebGPU ? LINE_ROUND_PLUGIN_WGSL : LINE_ROUND_PLUGIN]};
  }
}
