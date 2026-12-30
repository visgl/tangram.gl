// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import type {PathStyleExtensionProps} from '@deck.gl/extensions';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {isPathLayer, LinePathStyleExtension} from './line-path-style-extension';
import type {PackedPathAttribute} from './line-path-style-extension';
import {BEVEL_LIMIT, MIN_TURN_COSINE} from './line-segment-position';
import {projectPointsWGSL} from './line-style-wgsl';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

/** The value of `lineOffset_turn` at a round join: this and the cosine of half the turn. */
const ROUND_JOIN = 2;
/** The value of `lineOffset_turn` at a round end. The other values are at most 3. */
const ROUND_END = 4;
/** The cosine of half the sharpest turn that has a bevel or a round join. */
const MIN_JOIN_COSINE = 1 / BEVEL_LIMIT;
/** The least cosine of half a turn: a line that turns back divides by it. */
const MIN_HALF_TURN_COSINE = 0.01;

const VS = /* glsl */ `
out vec2 lineOffset_beyond;
out vec2 lineOffset_turn;
out vec2 lineOffset_gapAndBlur;

// The offset, the gap and the blur of the line, in pixels.
vec3 lineOffset_pixels;
// The width of the gap, in widths of the stroke.
float lineOffset_gap;

/** The tangent of half the turn between two segments, positive to the left, and lineOffset_turn. */
vec2 lineOffset_getTurn(
  vec2 before, vec2 after, bool isCap, bool isRoundCap, float jointType, float miterLimit
) {
  if (isCap) {
    return vec2(0.0, isRoundCap ? ${ROUND_END}.0 : 0.0);
  }
  vec2 a = normalize(before);
  vec2 b = normalize(after);
  float sine = a.x * b.y - a.y * b.x;
  float cosine = max(1.0 + dot(a, b), 0.0);
  float slope = cosine > ${MIN_TURN_COSINE} ? sine / cosine : 0.0;
  float halfTurnCosine = max(sqrt(0.5 * cosine), ${MIN_HALF_TURN_COSINE});
  float miter = 1.0 / halfTurnCosine;
  bool isRound = jointType > 0.5 && miter >= jointType;
  if (!isRound && miter <= miterLimit) {
    return vec2(slope, 0.0);
  }
  if (isRound && halfTurnCosine < ${MIN_JOIN_COSINE}) {
    return vec2(slope, ${ROUND_END}.0);
  }
  float turn = isRound ? ${ROUND_JOIN}.0 + halfTurnCosine : halfTurnCosine;
  return vec2(slope, sine > 0.0 ? -turn : turn);
}
`;

/**
 * Widens a line to the stroke that draws it: the gap and the two lines at its sides. A line without
 * width draws no gap. PathStyleExtension takes the offset in widths of the stroke.
 */
const VS_SIZE = /* glsl */ `
  {
    float lineWidth = 2.0 * (path.billboard ? size.x : size.x * project.scale);
    float gap = max(lineOffset_pixels.y, 0.0);
    float strokeWidth = gap > 0.0 ? gap + 2.0 * lineWidth : lineWidth;
    bool hasStroke = lineWidth > 0.0;
    size *= hasStroke ? strokeWidth / lineWidth : 0.0;
    instanceOffsets = hasStroke ? lineOffset_pixels.x / strokeWidth : 0.0;
    lineOffset_gap = hasStroke ? gap / strokeWidth : 0.0;
  }
`;

const VS_MAIN = /* glsl */ `
  lineOffset_beyond = vec2(-1.0);
  lineOffset_turn = vec2(0.0);
  lineOffset_gapAndBlur = vec2(
    lineOffset_gap, max(lineOffset_pixels.z, 0.0) * project.devicePixelRatio
  );
  if (!path.billboard) {
    bool endVertex = positions.x > 0.0;
    // Select the inputs, not the calls: one inlined projection, not two.
    vec3 otherPosition = project_position(
      endVertex ? instanceLeftPositions : instanceRightPositions,
      endVertex ? instanceLeftPositions64Low : instanceRightPositions64Low
    );
    vec3 start = endVertex ? prevPosition : currPosition;
    vec3 end = endVertex ? currPosition : nextPosition;
    mat3 rotationMatrix;
    mat3 rotation = project_needs_rotation(currPosition, rotationMatrix)
      ? rotationMatrix
      : mat3(1.0);
    vec2 before = ((start - (endVertex ? otherPosition : prevPosition)) * rotation).xy;
    vec2 segment = ((end - start) * rotation).xy;
    vec2 after = (((endVertex ? nextPosition : otherPosition) - end) * rotation).xy;
    // As in PathLayer, a repeated point ends the line, and starts it again.
    bool isPoint = length(segment) == 0.0;
    bool startCap =
      isPoint || instanceTypes == 1.0 || instanceTypes == 3.0 || length(before) == 0.0;
    bool endCap = isPoint || instanceTypes == 2.0 || instanceTypes == 3.0 || length(after) == 0.0;
    bool isRoundCap = path.capType > 0.5;
    float miterLimit = path.miterLimit + 1.0;
    vec2 startTurn = lineOffset_getTurn(
      before, segment, startCap, isRoundCap, path.jointType, miterLimit
    );
    vec2 endTurn = lineOffset_getTurn(
      segment, after, endCap, isRoundCap, path.jointType, miterLimit
    );
    lineOffset_beyond = vec2(-vPathPosition.y, vPathPosition.y - vPathLength) -
      2.0 * instanceOffsets * vec2(startTurn.x, endTurn.x);
    lineOffset_turn = vec2(startTurn.y, endTurn.y);
    // The fragment shader tests the joins of the line. PathLayer would test those of the wide
    // stroke. Its test of a cap stays: its circle around the end of the path has the cap in it.
    if (!(endVertex ? endCap : startCap)) {
      vJointType = 0.0;
      vMiterLength = 0.0;
    }
  }
`;

const FS = /* glsl */ `
in vec2 lineOffset_beyond;
in vec2 lineOffset_turn;
in vec2 lineOffset_gapAndBlur;

// The position across the stroke, from -1 at its right edge to 1 at its left edge.
float lineOffset_across;
// The coverage of the stroke.
float lineOffset_fade;

/**
 * The position across the stroke (x), the screen gradient of the distance that it measures (yz) and
 * the position across the bevel (w), in a bevel or round join: returns across outside of it. The
 * position p is from the corner of the line, to the left and past the end of the segment, in half
 * widths. Where both joins of a short segment reach a fragment, the one whose edge is nearer counts.
 */
vec4 lineOffset_getJoin(vec4 across, vec2 p, float turn, mat2 gradients) {
  bool isRound = abs(turn) > ${ROUND_JOIN}.0;
  float cosine = isRound ? abs(turn) - ${ROUND_JOIN}.0 : abs(turn);
  if (cosine < ${MIN_JOIN_COSINE} || cosine > 1.0) {
    return across;
  }
  float side = sign(turn);
  // From the inner corner of the join to the outer one.
  vec2 outward = vec2(side * cosine, sqrt(1.0 - cosine * cosine));
  float bevel = 1.0 - 2.0 * (cosine - dot(outward, p)) / (cosine + 1.0 / cosine);
  if (bevel <= max(side * p.x, across.w)) {
    return across;
  }
  if (!isRound) {
    return vec4(side * bevel, gradients * outward, bevel);
  }
  // How far p is on its ray from the inner corner to the arc around the corner of the line.
  vec2 inner = -outward / cosine;
  vec2 ray = p - inner;
  float a = dot(ray, ray);
  float b = dot(inner, ray);
  float c = dot(inner, inner) - 1.0;
  float part = a / max(sqrt(max(b * b - a * c, 0.0)) - b, 1e-6);
  return vec4(
    side * (2.0 * part - 1.0), gradients * normalize(inner * part + ray + 1e-6 * outward), bevel
  );
}

/** The part of a pixel that is before the edge of a flip bevel, which goes through the corner. */
float lineOffset_getFlipBevel(vec2 p, float turn, mat2 gradients) {
  float cosine = abs(turn);
  if (cosine == 0.0 || cosine >= ${MIN_JOIN_COSINE}) {
    return 1.0;
  }
  vec2 outward = vec2(turn, sqrt(1.0 - cosine * cosine));
  return clamp(0.5 - dot(outward, p) / max(length(gradients * outward), 1e-6), 0.0, 1.0);
}

/** Sets lineOffset_across and lineOffset_fade: x is the position across the straight stroke. */
void lineOffset_update(float x) {
  vec2 gradient = vec2(dFdx(x), dFdy(x));
  vec2 startGradient = vec2(dFdx(lineOffset_beyond.x), dFdy(lineOffset_beyond.x));
  vec2 endGradient = vec2(dFdx(lineOffset_beyond.y), dFdy(lineOffset_beyond.y));
  mat2 startGradients = mat2(gradient, startGradient);
  mat2 endGradients = mat2(gradient, endGradient);
  // MapLibre draws the stroke half a device pixel wider at each edge, also in its joins.
  float scale = 1.0 / (1.0 + 0.5 * length(gradient));
  vec2 fromStart = scale * vec2(x, lineOffset_beyond.x);
  vec2 fromEnd = scale * vec2(x, lineOffset_beyond.y);
  vec4 across = vec4(fromStart.x, gradient, -1e6);
  across = lineOffset_getJoin(across, fromStart, lineOffset_turn.x, startGradients);
  across = lineOffset_getJoin(across, fromEnd, lineOffset_turn.y, endGradients);
  lineOffset_across = across.x;
  // A round end is a half circle around the corner of the line.
  if (lineOffset_turn.x > ${ROUND_END - 0.5} && fromStart.y > 0.0) {
    float radius = length(fromStart);
    across = vec4(radius, startGradients * (fromStart / radius), 0.0);
  }
  if (lineOffset_turn.y > ${ROUND_END - 0.5} && fromEnd.y > 0.0) {
    float radius = length(fromEnd);
    across = vec4(radius, endGradients * (fromEnd / radius), 0.0);
  }
  // In device pixels, from the edges of the wider stroke.
  float halfWidth = 1.0 / max(length(across.yz), 1e-6);
  float fromCenter = abs(across.x) * (halfWidth + 0.5);
  float inside = halfWidth + 0.5 - fromCenter;
  float blur = lineOffset_gapAndBlur.y;
  if (lineOffset_gapAndBlur.x > 0.0) {
    inside = min(inside, fromCenter - lineOffset_gapAndBlur.x * halfWidth + blur + 0.5);
  }
  lineOffset_fade = clamp(inside / (blur + 1.0), 0.0, 1.0) *
    lineOffset_getFlipBevel(vec2(x, lineOffset_beyond.x), lineOffset_turn.x, startGradients) *
    lineOffset_getFlipBevel(vec2(x, lineOffset_beyond.y), lineOffset_turn.y, endGradients);
}
`;

/**
 * Draws the joins, the caps, the gap and the blur of a line with an offset or a gap, as MapLibre
 * GL JS draws them (`src/shaders/glsl/line.fragment.glsl` and `src/data/bucket/line_bucket.ts`).
 *
 * MapLibre draws a line with a `line-gap-width` as one stroke, as wide as the gap and the two lines
 * at its sides. It moves each vertex of the path by `line-offset` along the bisector of the two
 * segments, to the corner where the offset segments meet, and builds the join there. Each vertex
 * of a triangle has the position across the stroke, which is 0 at the center. The distance from
 * the center, in pixels, is this position times half the width of the stroke. The coverage follows
 * from it: it fades from both edges of the stroke and from both edges of the gap over `line-blur`
 * and one device pixel. So the gap and the blur go around a corner with the join.
 *
 * `PathStyleExtension` draws an offset line as a part of a wider stroke around the path. Its joins
 * and caps are around the path. The vertex shader finds the corner of the line at each end of the
 * segment. It gives the fragment shader:
 * - `lineOffset_beyond`: how far the fragment is past the corner at the start and at the end, along
 *   the segment, in half widths. It is linear, and so it interpolates exactly.
 * - `lineOffset_turn`: what the join at the start and at the end does to the stroke. 0 is a miter, a
 *   butt cap or a square cap. `ROUND_END` is a half circle around the corner: a round cap, or a round
 *   join after a turn of more than 120 degrees. Another value has the sign of the outer side of the
 *   join in `vPathPosition.x`. It is the cosine of half the turn, for a bevel from `MIN_JOIN_COSINE`
 *   on, and for a "flip bevel" below it. For a round join, it is that and `ROUND_JOIN`.
 * - `lineOffset_gapAndBlur`: the width of the gap in widths of the stroke, and the blur in device
 *   pixels.
 *
 * The triangles of a bevel or round join are between the inner corner of the join and its outer
 * edge: a chord between the outer corners of the two segments, or an arc. There the position across
 * the stroke changes from the inner corner to that edge.
 */
const LINE_OFFSET_PLUGIN = createShaderInjectionPlugin({
  name: 'lineOffset',
  vs: VS,
  fs: FS,
  inject: {
    'vs:#main-start': 'lineOffset_pixels = instanceOffsetGapBlur;',
    // After ZoomPaintExtension sets the width of the line, and before PathStyleExtension widens the
    // stroke by the offset.
    'vs:DECKGL_FILTER_SIZE': {order: -1, injection: VS_SIZE},
    // After PathStyleExtension maps the coordinates of the wide stroke to the line.
    'vs:#main-end': {order: 1, injection: VS_MAIN},
    // Before any fragment of the quad is discarded.
    'fs:#main-start': 'lineOffset_update(vPathPosition.x);',
    'fs:#main-end': /* glsl */ `
  if (lineOffset_fade <= 0.0) {
    discard;
  }
  if (!bool(picking.isActive)) {
#ifdef ANTIALIASING
    // Replaces the coverage of PathLayer.
    fragColor.a *= lineOffset_fade / max(smoothedge(0.0, edgePixels), 1e-6);
#else
    fragColor.a *= lineOffset_fade;
#endif
  }
`
  }
});

const WGSL = /* wgsl */ `
fn lineOffset_getTurn(before: vec2<f32>, after: vec2<f32>, isCap: bool) -> vec2<f32> {
  if (isCap) {
    return vec2<f32>(0.0, select(0.0, ${ROUND_END}.0, path.capType > 0.5));
  }
  let a = normalize(before);
  let b = normalize(after);
  let sine = a.x * b.y - a.y * b.x;
  let cosine = max(1.0 + dot(a, b), 0.0);
  let slope = select(0.0, sine / max(cosine, ${MIN_TURN_COSINE}), cosine > ${MIN_TURN_COSINE});
  let halfTurnCosine = max(sqrt(0.5 * cosine), ${MIN_HALF_TURN_COSINE});
  let miter = 1.0 / halfTurnCosine;
  let isRound = path.jointType > 0.5 && miter >= path.jointType;
  if (!isRound && miter <= path.miterLimit + 1.0) {
    return vec2<f32>(slope, 0.0);
  }
  if (isRound && halfTurnCosine < ${MIN_JOIN_COSINE}) {
    return vec2<f32>(slope, ${ROUND_END}.0);
  }
  let turn = select(halfTurnCosine, ${ROUND_JOIN}.0 + halfTurnCosine, isRound);
  return vec2<f32>(slope, select(turn, -turn, sine > 0.0));
}

fn lineOffset_getJoin(
  across: vec4<f32>, p: vec2<f32>, turn: f32, gradients: mat2x2<f32>
) -> vec4<f32> {
  let isRound = abs(turn) > ${ROUND_JOIN}.0;
  let cosine = select(abs(turn), abs(turn) - ${ROUND_JOIN}.0, isRound);
  if (cosine < ${MIN_JOIN_COSINE} || cosine > 1.0) {
    return across;
  }
  let side = sign(turn);
  let outward = vec2<f32>(side * cosine, sqrt(1.0 - cosine * cosine));
  let bevel = 1.0 - 2.0 * (cosine - dot(outward, p)) / (cosine + 1.0 / cosine);
  if (bevel <= max(side * p.x, across.w)) {
    return across;
  }
  if (!isRound) {
    return vec4<f32>(side * bevel, gradients * outward, bevel);
  }
  let inner = -outward / cosine;
  let ray = p - inner;
  let a = dot(ray, ray);
  let b = dot(inner, ray);
  let c = dot(inner, inner) - 1.0;
  let part = a / max(sqrt(max(b * b - a * c, 0.0)) - b, 1e-6);
  return vec4<f32>(
    side * (2.0 * part - 1.0), gradients * normalize(inner * part + ray + 1e-6 * outward), bevel
  );
}

fn lineOffset_getFlipBevel(p: vec2<f32>, turn: f32, gradients: mat2x2<f32>) -> f32 {
  let cosine = abs(turn);
  if (cosine == 0.0 || cosine >= ${MIN_JOIN_COSINE}) {
    return 1.0;
  }
  let outward = vec2<f32>(turn, sqrt(1.0 - cosine * cosine));
  return clamp(0.5 - dot(outward, p) / max(length(gradients * outward), 1e-6), 0.0, 1.0);
}

fn lineOffset_update(x: f32) {
  let gradient = vec2<f32>(dpdx(x), dpdy(x));
  let startGradient = vec2<f32>(dpdx(lineOffset_beyond.x), dpdy(lineOffset_beyond.x));
  let endGradient = vec2<f32>(dpdx(lineOffset_beyond.y), dpdy(lineOffset_beyond.y));
  let startGradients = mat2x2<f32>(gradient, startGradient);
  let endGradients = mat2x2<f32>(gradient, endGradient);
  let scale = 1.0 / (1.0 + 0.5 * length(gradient));
  let fromStart = scale * vec2<f32>(x, lineOffset_beyond.x);
  let fromEnd = scale * vec2<f32>(x, lineOffset_beyond.y);
  var across = vec4<f32>(fromStart.x, gradient, -1e6);
  across = lineOffset_getJoin(across, fromStart, lineOffset_turn.x, startGradients);
  across = lineOffset_getJoin(across, fromEnd, lineOffset_turn.y, endGradients);
  lineOffset_across = across.x;
  if (lineOffset_turn.x > ${ROUND_END - 0.5} && fromStart.y > 0.0) {
    let radius = length(fromStart);
    across = vec4<f32>(radius, startGradients * (fromStart / radius), 0.0);
  }
  if (lineOffset_turn.y > ${ROUND_END - 0.5} && fromEnd.y > 0.0) {
    let radius = length(fromEnd);
    across = vec4<f32>(radius, endGradients * (fromEnd / radius), 0.0);
  }
  let halfWidth = 1.0 / max(length(across.yz), 1e-6);
  let fromCenter = abs(across.x) * (halfWidth + 0.5);
  let gap = lineOffset_gapAndBlur.x;
  let blur = lineOffset_gapAndBlur.y;
  var inside = halfWidth + 0.5 - fromCenter;
  if (gap > 0.0) {
    inside = min(inside, fromCenter - gap * halfWidth + blur + 0.5);
  }
  lineOffset_fade = clamp(inside / (blur + 1.0), 0.0, 1.0) *
    lineOffset_getFlipBevel(vec2<f32>(x, lineOffset_beyond.x), lineOffset_turn.x, startGradients) *
    lineOffset_getFlipBevel(vec2<f32>(x, lineOffset_beyond.y), lineOffset_turn.y, endGradients);
}
${projectPointsWGSL('lineOffset_projectPoints')}
`;

/** `LINE_OFFSET_PLUGIN` for WebGPU. */
const lineOffsetWGSL: ShaderPlugin = {
  name: 'lineOffset',
  module: {name: 'lineOffset', source: WGSL},
  interStageVariables: {
    lineOffset_beyond: {type: 'vec2<f32>'},
    lineOffset_turn: {type: 'vec2<f32>'},
    lineOffset_gapAndBlur: {type: 'vec2<f32>'}
  },
  injections: [
    {
      stage: 'vertex',
      target: '#decl',
      wgsl: /* wgsl */ `
var<private> lineOffset_input: Attributes;
var<private> lineOffset_pixels: vec3<f32>;
var<private> lineOffset_gap: f32;
`
    },
    {
      stage: 'vertex',
      target: '#main-start',
      wgsl: 'lineOffset_input = attributes; lineOffset_pixels = instanceOffsetGapBlur;'
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: -1,
      wgsl: /* wgsl */ `
{
  // The hook has half the width in pixels.
  let lineWidth = 2.0 * (*size).x;
  let gap = max(lineOffset_pixels.y, 0.0);
  let strokeWidth = select(lineWidth, gap + 2.0 * lineWidth, gap > 0.0);
  instanceOffsets = 0.0;
  lineOffset_gap = 0.0;
  if (lineWidth > 0.0) {
    *size *= strokeWidth / lineWidth;
    instanceOffsets = lineOffset_pixels.x / strokeWidth;
    lineOffset_gap = gap / strokeWidth;
  }
}
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_PATH_STYLE_COORDINATES',
      order: 1,
      wgsl: /* wgsl */ `
{
  let p = lineOffset_input;
  lineOffset_beyond = vec2<f32>(-1.0);
  lineOffset_turn = vec2<f32>(0.0);
  lineOffset_gapAndBlur = vec2<f32>(
    lineOffset_gap, max(lineOffset_pixels.z, 0.0) * project.devicePixelRatio
  );
  if (path.billboard == 0) {
    let points = lineOffset_projectPoints(p, 4u);
    let rotation = project_needs_rotation(select(points[0], points[1], p.positions.x > 0.0));
    var local = mat3x3<f32>(1,0,0,0,1,0,0,0,1);
    if (rotation.needsRotation) { local = rotation.transform; }
    let before = ((points[0] - points[2]) * local).xy;
    let segment = ((points[1] - points[0]) * local).xy;
    let after = ((points[3] - points[1]) * local).xy;
    let isPoint = length(segment) == 0.0;
    let startCap =
      isPoint || p.instanceTypes == 1.0 || p.instanceTypes == 3.0 || length(before) == 0.0;
    let endCap =
      isPoint || p.instanceTypes == 2.0 || p.instanceTypes == 3.0 || length(after) == 0.0;
    let startTurn = lineOffset_getTurn(before, segment, startCap);
    let endTurn = lineOffset_getTurn(segment, after, endCap);
    let along = (*pathPosition).y;
    lineOffset_beyond = vec2<f32>(-along, along - *pathLength) -
      2.0 * instanceOffsets * vec2<f32>(startTurn.x, endTurn.x);
    lineOffset_turn = vec2<f32>(startTurn.y, endTurn.y);
    // PathLayer tests a join of the wide stroke only past the end of the segment.
    if (!startCap) { (*pathPosition).y = max((*pathPosition).y, 0.0); }
    if (!endCap) { (*pathPosition).y = min((*pathPosition).y, *pathLength); }
  }
}
`
    },
    {
      stage: 'fragment',
      target: '#decl',
      wgsl: 'var<private> lineOffset_across: f32; var<private> lineOffset_fade: f32;'
    },
    {
      stage: 'fragment',
      target: '#main-start',
      // Before LineDashExtension reads the result.
      order: -1,
      wgsl: 'lineOffset_update(varyings.vPathPosition.x);'
    },
    {
      stage: 'fragment',
      target: 'DECKGL_PATH_STYLE_COLOR',
      wgsl: /* wgsl */ `
if (lineOffset_fade <= 0.0) { discard; }
if (picking.isActive <= 0.5) { (*color).a *= lineOffset_fade / max(pathCoverage, 1e-6); }
`
    }
  ]
};

/** The offset, the gap and the blur of a line, in pixels (see `LineOffsetExtension`). */
const OFFSET_WITH_GAP_AND_BLUR: PackedPathAttribute = {
  name: 'instanceOffsets',
  input: 'instanceOffsetGapBlur',
  size: 3,
  accessor: 'getOffset'
};

/**
 * Draws the lines of a `PathLayer` with a `line-offset`, a `line-gap-width` and a `line-blur`, as
 * MapLibre GL JS draws them (see `LINE_OFFSET_PLUGIN`).
 *
 * `getOffset` gives three values for each path, in pixels: the offset, which is positive to the right
 * of the direction of the line, the gap and the blur. They share one vertex attribute, as a line with
 * an offset, dashes and a gradient has no other one left. The vertex shader makes the stroke: it is as
 * wide as the gap and the two lines at its sides. So `ZoomPaintExtension` can change the width of
 * the line and the three values at each frame (`lineOffset_pixels`). The layer must have
 * `antialiasing`, and must not also have `LineBlurExtension`. A round join of a shorter miter than its
 * round limit is that miter (see `getPathShapeProps`).
 */
export class LineOffsetExtension extends LinePathStyleExtension {
  static extensionName = 'LineOffsetExtension';
  static defaultProps = {
    ...LinePathStyleExtension.defaultProps,
    // `PathStyleExtension` has one value.
    getOffset: {type: 'accessor', value: [0, 0, 0] as any},
    // deck.gl compares `jointRounded` as a boolean: with the limit, it sees a change of the limit.
    lineRoundLimit: 0
  };

  /** The offset carries the gap and the blur of its path. */
  getPackedAttributes(): PackedPathAttribute[] {
    return [...super.getPackedAttributes(), OFFSET_WITH_GAP_AND_BLUR];
  }

  /** Add the shader of the joins, the caps, the gap and the blur. */
  getShaders(this: Layer<PathStyleExtensionProps>, extension: this) {
    const shaders = super.getShaders.call(this, extension);
    if (!isPathLayer(this)) {
      return shaders;
    }
    const plugin = this.context.device.type === 'webgpu' ? lineOffsetWGSL : LINE_OFFSET_PLUGIN;
    return {
      ...shaders,
      plugins: [...shaders.plugins, plugin],
      defines: {...shaders.defines, LINE_OFFSET_ENABLED: true}
    };
  }
}
