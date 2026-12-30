// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getLineShapeWGSL, hasPathOffset} from './line-style-wgsl';
import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import {isPathLayer} from './line-path-style-extension';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

const MIN_JOINT_SIN_HALF_ANGLE = 0.001;
/** The largest miter ratio that the line shape shader can measure. */
export const MAX_LINE_SHAPE_MITER_RATIO = 1 / MIN_JOINT_SIN_HALF_ANGLE;

/** The `path.capType` of a square cap. deck.gl extends a cap by this number: it must be tiny. */
const SQUARE_CAP = -1e-30;

/**
 * The deck.gl props of a line's caps and joins. The path shader of deck.gl reads `capRounded` and
 * `jointRounded` as the numbers `path.capType` and `path.jointType`, and draws a round cap or joint
 * for a number above 0.5. The shaders of a line read more from them. They have no uniform buffer of
 * their own for it: WebGPU guarantees only 12 in a stage, and a line can need these for other values.
 * - A `capType` below 0 is a square cap, for `LineShapeExtension`. deck.gl draws a butt cap.
 * - The `jointType` of a round join is its round limit: a join of a shorter miter, in half widths, is
 *   that miter. No miter is shorter than 1, the number for `true`.
 */
export function getPathShapeProps({
  lineCapRounded,
  lineCapSquare,
  lineJointRounded,
  lineRoundLimit
}: {
  lineCapRounded: boolean;
  lineCapSquare: boolean;
  lineJointRounded: boolean;
  lineRoundLimit: number;
}): {lineCapRounded: boolean | number; lineJointRounded: boolean | number} {
  return {
    lineCapRounded: lineCapSquare ? SQUARE_CAP : lineCapRounded,
    lineJointRounded: lineRoundLimit || lineJointRounded
  };
}

/**
 * How far the line is cut beyond a joint, in half widths along the joint's outward miter
 * direction, as MapLibre GL JS draws it. A miter within the limit is not cut. Beyond the limit,
 * a miter becomes a bevel: the chord between the two outer corners, `sinHalfAngle` from the
 * vertex. Past a miter of two half widths MapLibre draws its "flip bevel", whose edge passes
 * through the vertex. A round join is not cut.
 */
const JOINT_CUT = /* glsl */ `
vec3 lineShape_getJoint(vec2 deltaA, vec2 deltaB, bool isCap, float jointType, float miterLimit) {
  float lenA = length(deltaA);
  float lenB = length(deltaB);
  if (isCap || lenA == 0.0 || lenB == 0.0) {
    return vec3(0.0, 0.0, 1e6);
  }
  vec2 dirA = deltaA / lenA;
  vec2 dirB = deltaB / lenB;
  float sinHalfAngle = sqrt(max(0.5 + 0.5 * dot(dirA, dirB), 0.0));
  float miterSize = 1.0 / max(sinHalfAngle, ${MIN_JOINT_SIN_HALF_ANGLE});
  bool isRound = jointType > 0.5 && miterSize >= jointType;
  vec2 outward = dirA - dirB;
  if (isRound || miterSize <= miterLimit || length(outward) == 0.0) {
    return vec3(0.0, 0.0, 1e6);
  }
  return vec3(normalize(outward), miterSize > 2.0 ? 0.0 : sinHalfAngle);
}
`;

const LINE_SHAPE_PLUGIN = createShaderInjectionPlugin({
  name: 'lineShape',
  vs: /* glsl */ `
${JOINT_CUT}
// Per joint: how far this vertex is beyond the joint, and where the joint is cut.
out vec2 lineShape_beyond;
out vec2 lineShape_cut;
`,
  fs: /* glsl */ `
in vec2 lineShape_beyond;
in vec2 lineShape_cut;
`,
  inject: {
    'vs:#main-end': {
      order: 1,
      injection: /* glsl */ `
  lineShape_beyond = vec2(0.0);
  lineShape_cut = vec2(1e6);
  if (!path.billboard) {
    bool endVertex = positions.x > 0.0;
    // PathLayer has the previous, current and next points of this vertex. The segment's other
    // joint takes the point beyond the segment's other end.
    // Select the inputs, not the calls: one inlined projection, not two.
    vec3 otherPosition = project_position(
      endVertex ? instanceLeftPositions : instanceRightPositions,
      endVertex ? instanceLeftPositions64Low : instanceRightPositions64Low
    );
    vec3 left = endVertex ? otherPosition : prevPosition;
    vec3 start = endVertex ? prevPosition : currPosition;
    vec3 end = endVertex ? currPosition : nextPosition;
    vec3 right = endVertex ? nextPosition : otherPosition;
    mat3 rotationMatrix;
    bool needsRotation = project_needs_rotation(currPosition, rotationMatrix);
    mat3 rotation = needsRotation ? rotationMatrix : mat3(1.0);
    vec2 segment = ((end - start) * rotation).xy;
    vec2 beforeStart = ((start - left) * rotation).xy;
    vec2 afterEnd = ((right - end) * rotation).xy;
    bool isPathStart = instanceTypes == 1.0 || instanceTypes == 3.0;
    bool isPathEnd = instanceTypes == 2.0 || instanceTypes == 3.0;

    if (path.capType < 0.0 && length(segment) > 0.0) {
      // MapLibre extends the cap's vertices beyond the endpoint and keeps the endpoint's line
      // distance on them, so the dashes of the first and last segments stretch over the caps.
      float capDirection = 0.0;
      if (!endVertex && isPathStart) {
        capDirection = -1.0;
      } else if (endVertex && isPathEnd) {
        capDirection = 1.0;
      }
      float capLength = width.x;
#ifdef PATH_STYLE_OFFSET
      capLength /= abs(instanceOffsets * 2.0) + 1.0;
#endif
      vec3 shift = vec3(normalize(segment) * capDirection * capLength, 0.0);
      if (needsRotation) {
        shift = rotationMatrix * shift;
      }
      geometry.position.xyz += shift;
      gl_Position += project.viewProjectionMatrix * vec4(shift, 0.0);
    }

#ifndef PATH_STYLE_OFFSET
    // LineOffsetExtension draws the joins of an offset line, which are not on the path.
    if (width.x > 0.0) {
      vec3 startJoint = lineShape_getJoint(
        beforeStart, segment, isPathStart, path.jointType, path.miterLimit + 1.0
      );
      vec3 endJoint = lineShape_getJoint(
        segment, afterEnd, isPathEnd, path.jointType, path.miterLimit + 1.0
      );
      vec2 fromStart = ((geometry.position.xyz - start) * rotation).xy / width.x;
      vec2 fromEnd = ((geometry.position.xyz - end) * rotation).xy / width.x;
      lineShape_beyond = vec2(dot(fromStart, startJoint.xy), dot(fromEnd, endJoint.xy));
      lineShape_cut = vec2(startJoint.z, endJoint.z);
    }
#endif
  }
`
    },
    'fs:#main-end': {
      order: 1,
      injection: /* glsl */ `
  // Both are affine in the fragment's position, so they interpolate exactly.
#ifndef PATH_STYLE_OFFSET
  if (lineShape_beyond.x > lineShape_cut.x || lineShape_beyond.y > lineShape_cut.y) {
    discard;
  }
#endif
`
    }
  }
});

const LINE_SHAPE_WGSL = getLineShapeWGSL(false);
const LINE_SHAPE_OFFSET_WGSL = getLineShapeWGSL(true);

/**
 * Draws a `PathLayer`'s caps and joins as MapLibre GL JS draws `line-cap` and `line-join`, which
 * deck.gl does not: with a square cap (see `getPathShapeProps`), each end of a path extends past its
 * endpoint by half the width of the stroke. A join whose miter exceeds `miterLimit + 1` half widths is
 * bevelled (see `JOINT_CUT`), except the joins of an offset line, which `LineOffsetExtension` draws.
 * Adds no vertex attribute. The shader applies to non-billboard paths.
 */
export class LineShapeExtension extends LayerExtension {
  static extensionName = 'LineShapeExtension';
  /** deck.gl compares `capRounded` as a boolean: with this prop, it sees a change to a square cap. */
  static defaultProps = {lineCapSquare: false};

  /** Install the shape shader on supported PathLayers. */
  getShaders(this: Layer) {
    if (!isPathLayer(this)) {
      return {};
    }
    if (this.context.device.type !== 'webgpu') {
      return {plugins: [LINE_SHAPE_PLUGIN], defines: {LINE_SHAPE_CUTS: true}};
    }
    return {
      plugins: [hasPathOffset(this) ? LINE_SHAPE_OFFSET_WGSL : LINE_SHAPE_WGSL],
      defines: {LINE_SHAPE_CUTS: true}
    };
  }
}
