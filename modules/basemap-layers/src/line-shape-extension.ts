// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getLineShapeWGSL, hasPathOffset, lineOffsetWGSL, packPathStyleDashWGSL} from './line-style-wgsl';
import {LayerExtension} from '@deck.gl/core';
import type {Accessor, CompositeLayer, Layer, LayerContext, UpdateParameters} from '@deck.gl/core';
import {PathStyleExtension} from '@deck.gl/extensions';
import type {PathStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

type LineShapeProps = {lineCapSquare?: boolean};

const MIN_JOINT_SIN_HALF_ANGLE = 0.001;
/** The largest miter ratio that the line shape shader can measure. */
export const MAX_LINE_SHAPE_MITER_RATIO = 1 / MIN_JOINT_SIN_HALF_ANGLE;

const UNIFORMS = /* glsl */ `
layout(std140) uniform lineShapeUniforms {
  float squareCap;
} lineShape;
`;

/**
 * How far the line is cut beyond a joint, in half widths along the joint's outward miter
 * direction, as MapLibre GL JS draws it. A miter within the limit is not cut. Beyond the limit,
 * a miter becomes a bevel: the chord between the two outer corners, `sinHalfAngle` from the
 * vertex. Past a miter of two half widths MapLibre draws its "flip bevel", whose edge passes
 * through the vertex. `prefix` names the function `<prefix>_getJoint`.
 */
const getJointCut = (prefix: string) => /* glsl */ `
vec3 ${prefix}_getJoint(vec2 deltaA, vec2 deltaB, bool isCap, bool isRound, float miterLimit) {
  float lenA = length(deltaA);
  float lenB = length(deltaB);
  if (isCap || isRound || lenA == 0.0 || lenB == 0.0) {
    return vec3(0.0, 0.0, 1e6);
  }
  vec2 dirA = deltaA / lenA;
  vec2 dirB = deltaB / lenB;
  float sinHalfAngle = sqrt(max(0.5 + 0.5 * dot(dirA, dirB), 0.0));
  float miterSize = 1.0 / max(sinHalfAngle, ${MIN_JOINT_SIN_HALF_ANGLE});
  vec2 outward = dirA - dirB;
  if (miterSize <= miterLimit || length(outward) == 0.0) {
    return vec3(0.0, 0.0, 1e6);
  }
  return vec3(normalize(outward), miterSize > 2.0 ? 0.0 : sinHalfAngle);
}
`;

const LINE_SHAPE_PLUGIN = createShaderInjectionPlugin({
  name: 'lineShape',
  vs: /* glsl */ `
${UNIFORMS}
${getJointCut('lineShape')}
// Per joint: how far this vertex is beyond the joint, and where the joint is cut.
out vec2 lineShape_beyond;
out vec2 lineShape_cut;
`,
  fs: /* glsl */ `
in vec2 lineShape_beyond;
in vec2 lineShape_cut;
`,
  uniformTypes: {squareCap: 'f32'},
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

    if (lineShape.squareCap > 0.5 && length(segment) > 0.0) {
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
#ifdef LINE_SHAPE_GAP_CAP
      // A gap's cap reaches as far past the end as the gap's outer edge is from its center.
      if (instanceOffsetAndCap.y != 0.0) {
        capLength = project_pixel_size(abs(instanceOffsetAndCap.y));
      }
#endif
#endif
      vec3 shift = vec3(normalize(segment) * capDirection * capLength, 0.0);
      if (needsRotation) {
        shift = rotationMatrix * shift;
      }
      geometry.position.xyz += shift;
      gl_Position += project.viewProjectionMatrix * vec4(shift, 0.0);
    }

#ifndef PATH_STYLE_OFFSET
    // Offset lines turn their corners away from the path: their joints keep PathLayer's cut.
    if (width.x > 0.0) {
      vec3 startJoint = lineShape_getJoint(
        beforeStart, segment, isPathStart, path.jointType > 0.5, path.miterLimit + 1.0
      );
      vec3 endJoint = lineShape_getJoint(
        segment, afterEnd, isPathEnd, path.jointType > 0.5, path.miterLimit + 1.0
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

function isPathLayer(layer: Layer): boolean {
  return 'pathTesselator' in (layer.state || {});
}

const LINE_SHAPE_WGSL = getLineShapeWGSL(false);
const LINE_SHAPE_OFFSET_WGSL = getLineShapeWGSL(true);

/**
 * Draws a `PathLayer`'s caps and joins as MapLibre GL JS draws `line-cap` and `line-join`, which
 * deck.gl does not: with `lineCapSquare`, each end of a path extends past its endpoint by half
 * the line's width, or by half the gap plus the line width for a gap. A join whose miter exceeds
 * `miterLimit + 1` half widths is bevelled (see `getJointCut`). Set `capRounded: false` for
 * a square cap. Adds no vertex attribute. The shader applies to non-billboard paths.
 */
export class LineShapeExtension extends LayerExtension {
  static extensionName = 'LineShapeExtension';
  static defaultProps = {lineCapSquare: false};

  /** Forward the cap choice to the shader. */
  updateState(this: Layer<LineShapeProps>, {props}: UpdateParameters<Layer<LineShapeProps>>) {
    if (isPathLayer(this)) {
      this.setShaderModuleProps({lineShape: {squareCap: props.lineCapSquare ? 1 : 0}});
    }
  }

  /** Install the shape shader on supported PathLayers. */
  getShaders(this: Layer) {
    if (!isPathLayer(this)) {
      return {};
    }
    if (this.context.device.type !== 'webgpu') {
      return {plugins: [LINE_SHAPE_PLUGIN]};
    }
    return {plugins: [hasPathOffset(this) ? LINE_SHAPE_OFFSET_WGSL : LINE_SHAPE_WGSL]};
  }
}

const OFFSET_JOIN_UNIFORMS = /* glsl */ `
layout(std140) uniform lineOffsetUniforms {
  float capRing;
} lineOffset;
`;

/**
 * What each end of a segment does to the fragments of an offset line, in `lineOffset_joint.zw`.
 * NONE keeps them: a miter within the limit, or a butt or square cap. CUT keeps them up to the
 * bevel's chord. ROUND keeps them, past the end's perpendicular, within the join's ring. RING
 * keeps only the end of a gap's cap ring, and HIDE nothing.
 */
const OFFSET_JOIN_KIND = {NONE: 0, CUT: 1, ROUND: 2, RING: 3, HIDE: 4};

/**
 * Draws the joins and caps of the line that PathStyleExtension offsets, as MapLibre GL JS draws
 * the joins and caps of an offset line (`line-offset`, and the two sides of `line-gap-width`): on
 * the offset line's own corners rather than the path's. PathStyleExtension draws an offset line as
 * the part of a stroke `abs(2 * offset) + 1` widths wide that the line covers, so its corners are
 * the wide stroke's: cut by its miter limit, or by its round join or cap around the path's vertex,
 * which open the corners outside the path and leave the line's ends square.
 *
 * MapLibre moves each vertex of a line by `line-offset` along the bisector of the two segments'
 * normals, `1 / cos(turn / 2)` offsets long, where the offset segments meet, and builds the join
 * there (MapLibre GL JS, `src/data/bucket/line_bucket.ts`, `addLine` and `addCurrentVertex`; and
 * `src/shaders/glsl/line.vertex.glsl`). A gap is one stroke as wide as the gap and its two lines,
 * centered on the offset path, with the gap as its hole (`line.fragment.glsl`), so the two lines
 * share the joins of that stroke: a bevel's chord and a round join's arc are around the gap's
 * center.
 *
 * For each end of a segment, the vertex shader finds that vertex: of the offset line, or for a
 * line of a gap, of the gap's center. It passes each fragment's position from the vertex, in the
 * line's half widths, which is affine in the position and so interpolates exactly. The fragment
 * shader cuts the bevel or flip bevel of `getJointCut` there, at the gap's outer edge, or keeps the
 * ring of a round join: from the vertex, out to the line's outer edge and, for a gap, from its
 * inner edge. A cap is the line's own. PathLayer's own corner tests on the wide stroke are
 * switched off at joins.
 *
 * The second component of `instanceOffsetAndCap` is the distance in pixels from the gap's center
 * to the outer edge of this line, signed as `getLineOffset`'s `side`, or 0 without a gap. With
 * `capRing`, the layer draws only the round caps of a gap: from a line centered on the gap and as
 * wide as the gap and its two lines, the half rings past the ends of the path, outside the gap,
 * whose radius in pixels is then that component. With `line-blur`, the ring's inner edge fades
 * into the gap over the blur, as the lines' inner edges do (see `lineOffset_getCapRingCoverage`).
 */
const OFFSET_JOIN_PLUGIN = createShaderInjectionPlugin({
  name: 'lineOffset',
  vs: /* glsl */ `
${OFFSET_JOIN_UNIFORMS}
${getJointCut('lineOffset')}
// From the vertices at the segment's start and end, in the line's half widths.
out vec4 lineOffset_q;
// How far past the perpendicular of each vertex (xy), and along each join's outward direction (zw).
out vec4 lineOffset_beyond;
// The bevel cut of each end (xy) and what each end does (zw, OFFSET_JOIN_KIND).
flat out vec4 lineOffset_joint;
// The outer and inner radius of each end's round join or cap.
flat out vec4 lineOffset_radii;

/** Where an offset of one moves a vertex between segments in directions dirA and dirB. */
vec2 lineOffset_getCorner(vec2 dirA, vec2 dirB) {
  vec2 rightA = vec2(dirA.y, -dirA.x);
  vec2 rightB = vec2(dirB.y, -dirB.x);
  float denominator = 1.0 + dot(rightA, rightB);
  // The same longest miter as PathLayer's.
  return denominator > 2.0 * ${MIN_JOINT_SIN_HALF_ANGLE * MIN_JOINT_SIN_HALF_ANGLE}
    ? (rightA + rightB) / denominator
    : rightA;
}
`,
  fs: /* glsl */ `
${OFFSET_JOIN_UNIFORMS}
in vec4 lineOffset_q;
in vec4 lineOffset_beyond;
flat in vec4 lineOffset_joint;
flat in vec4 lineOffset_radii;

/** The coverage of a ring: 1 inside, 0 outside, over a pixel at its edges. */
float lineOffset_getRingCoverage(float radius, vec2 radii, float gradient) {
  // Without a hole there is no inner edge, and the center is inside.
  float inside = radii.y > 0.0 ? min(radii.x - radius, radius - radii.y) : radii.x - radius;
  return clamp(inside / gradient + 0.5, 0.0, 1.0);
}

/**
 * The coverage of a gap's round cap ring, in device pixels: as MapLibre GL JS fades a gap's stroke
 * by the distance from its center (\`line.fragment.glsl\`), and as the gap's two lines fade across
 * (see \`getBlurredLineWidth\`), the inner edge fades over \`blur\` and a pixel, from half a pixel
 * inside the gap's edge to \`blur\` and half a pixel into the gap. The outer edge has a pixel of
 * antialiasing, on which LineBlurExtension's fade draws the blur.
 */
vec2 lineOffset_getCapRingCoverage(float radius, vec2 radii, float gradient, float blur) {
  return vec2(
    clamp((radii.x - radius) / gradient + 0.5, 0.0, 1.0),
    clamp(((radius - radii.y) / gradient + blur + 0.5) / (blur + 1.0), 0.0, 1.0)
  );
}

/** The coverage of one end's join or cap. */
float lineOffset_getCoverage(
  float beyond, float outward, float radius, float cut, float kind, vec2 radii, vec2 gradient
) {
  if (kind == ${OFFSET_JOIN_KIND.CUT}.0) {
    return clamp((cut - outward) / gradient.y + 0.5, 0.0, 1.0);
  }
  if (kind == ${OFFSET_JOIN_KIND.ROUND}.0 && beyond > 0.0) {
    return lineOffset_getRingCoverage(radius, radii, gradient.x);
  }
  return 1.0;
}
`,
  uniformTypes: {capRing: 'f32'},
  inject: {
    'vs:#main-end': {
      // After LineShapeExtension, which moves the vertices of square caps.
      order: 2,
      injection: /* glsl */ `
  lineOffset_q = vec4(0.0);
  lineOffset_beyond = vec4(0.0);
  lineOffset_joint = vec4(1e6, 1e6, ${OFFSET_JOIN_KIND.NONE}.0, ${OFFSET_JOIN_KIND.NONE}.0);
  lineOffset_radii = vec4(1.0, 0.0, 1.0, 0.0);
  float lineOffset_halfWidth = width.x / (abs(instanceOffsets * 2.0) + 1.0);
  if (!path.billboard && lineOffset_halfWidth > 0.0) {
    bool endVertex = positions.x > 0.0;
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
    mat3 rotation = project_needs_rotation(currPosition, rotationMatrix)
      ? rotationMatrix
      : mat3(1.0);
    vec2 segment = ((end - start) * rotation).xy;
    vec2 beforeStart = ((start - left) * rotation).xy;
    vec2 afterEnd = ((right - end) * rotation).xy;
    vec2 dir = length(segment) > 0.0 ? normalize(segment) : vec2(1.0, 0.0);
    bool startCap = instanceTypes == 1.0 || instanceTypes == 3.0 || length(beforeStart) == 0.0;
    bool endCap = instanceTypes == 2.0 || instanceTypes == 3.0 || length(afterEnd) == 0.0;
    bool isRound = path.jointType > 0.5;
    bool capRing = lineOffset.capRing > 0.5;
    // In the line's half widths, positive to the right of the path.
    float lineCenter = 2.0 * instanceOffsets;
    float gapEdge = project_pixel_size(instanceOffsetAndCap.y) / lineOffset_halfWidth;
    // A join of a gap's line is around the gap's center, a cap around the line's own end.
    float gapCenter = capRing || gapEdge == 0.0 ? 0.0 : -sign(gapEdge) * (abs(gapEdge) - 1.0);
    vec2 joinRadii = vec2(abs(gapCenter) + 1.0, max(abs(gapCenter) - 1.0, 0.0));
    vec2 capRadii = capRing ? vec2(1.0, abs(gapEdge)) : vec2(1.0, 0.0);
    float capKind = capRing
      ? ${OFFSET_JOIN_KIND.RING}.0
      : path.capType > 0.5 ? ${OFFSET_JOIN_KIND.ROUND}.0 : ${OFFSET_JOIN_KIND.NONE}.0;
    vec2 startCorner = startCap ? vec2(dir.y, -dir.x) : lineOffset_getCorner(normalize(beforeStart), dir);
    vec2 endCorner = endCap ? vec2(dir.y, -dir.x) : lineOffset_getCorner(dir, normalize(afterEnd));
    vec2 qStart = ((geometry.position.xyz - start) * rotation).xy / lineOffset_halfWidth -
      (lineCenter + (startCap ? 0.0 : gapCenter)) * startCorner;
    vec2 qEnd = ((geometry.position.xyz - end) * rotation).xy / lineOffset_halfWidth -
      (lineCenter + (endCap ? 0.0 : gapCenter)) * endCorner;
    vec3 startJoint = lineOffset_getJoint(
      beforeStart, segment, startCap, isRound, path.miterLimit + 1.0
    );
    vec3 endJoint = lineOffset_getJoint(segment, afterEnd, endCap, isRound, path.miterLimit + 1.0);
    float joinKind = capRing
      ? ${OFFSET_JOIN_KIND.HIDE}.0
      : isRound ? ${OFFSET_JOIN_KIND.ROUND}.0 : ${OFFSET_JOIN_KIND.CUT}.0;
    float startKind = startCap
      ? capKind
      : joinKind == ${OFFSET_JOIN_KIND.CUT}.0 && startJoint.z > 1e5
        ? ${OFFSET_JOIN_KIND.NONE}.0
        : joinKind;
    float endKind = endCap
      ? capKind
      : joinKind == ${OFFSET_JOIN_KIND.CUT}.0 && endJoint.z > 1e5
        ? ${OFFSET_JOIN_KIND.NONE}.0
        : joinKind;
    lineOffset_q = vec4(qStart, qEnd);
    lineOffset_beyond = vec4(
      dot(qStart, -dir), dot(qEnd, dir), dot(qStart, startJoint.xy), dot(qEnd, endJoint.xy)
    );
    // The bevel's chord is between the outer corners of the gap's stroke.
    lineOffset_joint = vec4(
      startJoint.z * joinRadii.x, endJoint.z * joinRadii.x, startKind, endKind
    );
    lineOffset_radii = vec4(
      startCap ? capRadii : joinRadii, endCap ? capRadii : joinRadii
    );
    // The joins are tested here, not the wide stroke's. Caps keep PathLayer's test, whose circle
    // around the path's end contains the line's own.
    bool isCap = endVertex ? endCap : startCap;
    if (!isCap) {
      vJointType = 0.0;
      vMiterLength = 0.0;
    }
  }
`
    },
    'fs:#main-start': {
      order: 2,
      injection: /* glsl */ `
  // Taken before any fragment of the quad is discarded.
  vec2 lineOffset_radius = vec2(length(lineOffset_q.xy), length(lineOffset_q.zw));
  // A radius changes in every direction around its center, where fwidth would be up to 1.41
  // times its Euclidean gradient and shorten a blurred fade: the radii take the gradient's length.
  // Neighboring pixels around a center can have the same radius, so take the gradient of the
  // offset from the center along its own direction, not the difference of the radii.
  vec4 lineOffset_direction = lineOffset_q / max(lineOffset_radius.xxyy, vec4(1e-6));
  vec4 lineOffset_qDx = dFdx(lineOffset_q) * lineOffset_direction;
  vec4 lineOffset_qDy = dFdy(lineOffset_q) * lineOffset_direction;
  vec2 lineOffset_radiusDx = lineOffset_qDx.xz + lineOffset_qDx.yw;
  vec2 lineOffset_radiusDy = lineOffset_qDy.xz + lineOffset_qDy.yw;
  vec4 lineOffset_gradient = max(
    vec4(
      length(vec2(lineOffset_radiusDx.x, lineOffset_radiusDy.x)),
      length(vec2(lineOffset_radiusDx.y, lineOffset_radiusDy.y)),
      fwidth(lineOffset_beyond.zw)
    ),
    vec4(1e-6)
  );
`
    },
    'fs:#main-end': {
      order: 2,
      injection: /* glsl */ `
  float lineOffset_coverage;
  if (lineOffset.capRing > 0.5) {
    // Only past an end of the path, between the gap and the outer edge of the gap's lines.
    bool atStart = lineOffset_joint.z == ${OFFSET_JOIN_KIND.RING}.0 && lineOffset_beyond.x > 0.0;
    bool atEnd = lineOffset_joint.w == ${OFFSET_JOIN_KIND.RING}.0 && lineOffset_beyond.y > 0.0;
    float lineOffset_ringBlur = 0.0;
    // The coverage that LineBlurExtension drew, whose fade follows the ring's outer circle.
    float lineOffset_blurFade = 1.0;
#if defined(LINE_BLUR_ENABLED) && defined(ANTIALIASING)
    lineOffset_ringBlur = lineBlur_blur;
    lineOffset_blurFade = lineBlur_fade;
#endif
    vec2 lineOffset_ring = atStart
      ? lineOffset_getCapRingCoverage(
          lineOffset_radius.x, lineOffset_radii.xy, lineOffset_gradient.x, lineOffset_ringBlur
        )
      : lineOffset_getCapRingCoverage(
          lineOffset_radius.y, lineOffset_radii.zw, lineOffset_gradient.y, lineOffset_ringBlur
        );
    // The lines take the lesser of their two fades, so the ring takes the lesser of the outer
    // edge's coverage and the inner edge's fade, not their product.
    lineOffset_coverage = atStart || atEnd
      ? min(lineOffset_ring.x, min(lineOffset_ring.y / max(lineOffset_blurFade, 1e-6), 1.0))
      : 0.0;
  } else {
    lineOffset_coverage = min(
      lineOffset_getCoverage(
        lineOffset_beyond.x, lineOffset_beyond.z, lineOffset_radius.x,
        lineOffset_joint.x, lineOffset_joint.z, lineOffset_radii.xy, lineOffset_gradient.xz
      ),
      lineOffset_getCoverage(
        lineOffset_beyond.y, lineOffset_beyond.w, lineOffset_radius.y,
        lineOffset_joint.y, lineOffset_joint.w, lineOffset_radii.zw, lineOffset_gradient.yw
      )
    );
  }
  if (lineOffset_coverage <= 0.0) {
    discard;
  }
  if (!bool(picking.isActive)) {
    fragColor.a *= lineOffset_coverage;
  }
`
    }
  }
});

/**
 * `PathStyleExtension` with fewer inter-stage locations on WebGPU, which leaves room for an
 * extension of the application (see `packPathStyleDashWGSL`). It draws the same dashes.
 */
export class PackedPathStyleExtension extends PathStyleExtension {
  static extensionName = 'PackedPathStyleExtension';

  /** Pack the dash values of the WGSL shader. */
  getShaders(this: Layer<PathStyleExtensionProps>, extension: this) {
    const shaders = super.getShaders.call(this, extension);
    return this.context.device.type === 'webgpu' && shaders?.plugins
      ? {...shaders, plugins: (shaders.plugins as ShaderPlugin[]).map(packPathStyleDashWGSL)}
      : shaders;
  }
}

/**
 * Carries `getGapEdge` alongside the lateral offset: per path, the pixels from the gap's center to
 * the outer edge of this line of a `line-gap-width`, signed as `getLineOffset`'s `side`, or 0
 * without a gap. It is as far as a square cap reaches past the path's end. WebGL2 only guarantees
 * 16 vertex attributes, all of which a dashed and offset path already uses. The offset
 * line's joins and caps are drawn on its own corners (see `OFFSET_JOIN_PLUGIN`). With
 * `offsetCapRing`, the layer draws only the round cap rings of a gap, and `getGapEdge` gives the
 * radius of the gap.
 */
export class GapCapOffsetExtension extends PackedPathStyleExtension {
  static extensionName = 'GapCapOffsetExtension';
  static defaultProps = {
    ...PathStyleExtension.defaultProps,
    getGapEdge: {type: 'accessor', value: 0},
    offsetCapRing: false
  };

  /** Pack the lateral offset and the per-feature gap edge into one accessor. */
  getSubLayerProps(this: CompositeLayer, extension: this) {
    const props: {
      getOffset: Accessor<unknown, number>;
      getGapEdge: Accessor<unknown, number>;
      updateTriggers: Record<string, unknown>;
    } = LayerExtension.prototype.getSubLayerProps.call(this, extension);
    const {getOffset, getGapEdge, updateTriggers} = props;
    // Constant paint gives both accessors the same tuple. Keep its numbers at the top
    // level so deck.gl can compare them when a zoom step creates a new tuple.
    const {getOffset: offsetTrigger, getGapEdge: edgeTrigger} = updateTriggers;
    const packed: Accessor<unknown, [number, number]> = (feature, info) => [
      typeof getOffset === 'function' ? getOffset(feature, info) : getOffset,
      typeof getGapEdge === 'function' ? getGapEdge(feature, info) : getGapEdge
    ];
    return {
      ...props,
      getOffset: packed,
      updateTriggers: {
        ...updateTriggers,
        getOffset:
          Array.isArray(offsetTrigger) && (edgeTrigger === undefined || edgeTrigger === offsetTrigger)
            ? offsetTrigger
            : [offsetTrigger, edgeTrigger]
      }
    };
  }

  /** Use the packed buffer from the first model build. */
  initializeState(this: Layer<PathStyleExtensionProps>, context: LayerContext, extension: this) {
    addGapCapOffsetAttribute(this);
    super.initializeState.call(this, context, extension);
  }

  /** Refresh the layout if an existing path starts drawing with an offset. */
  updateState(
    this: Layer<PathStyleExtensionProps>,
    params: UpdateParameters<Layer<PathStyleExtensionProps>>,
    extension: this
  ) {
    if (params.changeFlags.extensionsChanged) {
      addGapCapOffsetAttribute(this);
    }
    super.updateState.call(this, params, extension);
    if (isPathLayer(this)) {
      const {offsetCapRing} = this.props as {offsetCapRing?: boolean};
      this.setShaderModuleProps({lineOffset: {capRing: offsetCapRing ? 1 : 0}});
    }
  }

  /**
   * Adapt the existing PathStyle shader to read the first component for lateral offsets, and
   * draw the offset line's own joins and caps (see `OFFSET_JOIN_PLUGIN`).
   */
  getShaders(this: Layer<PathStyleExtensionProps>, extension: this) {
    const shaders = super.getShaders.call(this, extension);
    if (!isPathLayer(this)) {
      return shaders;
    }
    const plugins = (shaders.plugins as ShaderPlugin[]).map(plugin => {
      const vertexInputs = {...plugin.vertexInputs};
      delete vertexInputs.instanceOffsets;
      vertexInputs.instanceOffsetAndCap = 'vec2<f32>';
      return {
        ...plugin,
        vertexInputs,
        module: {
          ...plugin.module,
          name: plugin.name,
          vs: `${plugin.module?.vs ?? ''}\n#define instanceOffsets instanceOffsetAndCap.x\n`
        }
      };
    });
    return {
      ...shaders,
      plugins: [...plugins, this.context.device.type === 'webgpu' ? lineOffsetWGSL : OFFSET_JOIN_PLUGIN],
      defines: {...shaders.defines, LINE_SHAPE_GAP_CAP: true}
    };
  }
}

function addGapCapOffsetAttribute(layer: Layer): void {
  if (!isPathLayer(layer)) {
    return;
  }
  const attributes = layer.getAttributeManager();
  if (attributes && attributes.getAttributes().instanceOffsets?.size !== 2) {
    attributes.remove(['instanceOffsets']);
    attributes.addInstanced({
      instanceOffsets: {
        size: 2,
        accessor: 'getOffset',
        shaderAttributes: {instanceOffsetAndCap: {}}
      }
    });
    attributes.getAttributes().instanceOffsets.setLayoutChanged();
  }
}
