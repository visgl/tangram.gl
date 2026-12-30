// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';
import {projectPointsWGSL} from './line-style-wgsl';

/** `1 + cos(turn)` of the sharpest turn: more than 0, as a line that turns back divides by it. */
const MIN_TURN_COSINE = 0.000002;
/** The default `line-round-limit`: MapLibre draws a round join of a shorter miter as that miter. */
const ROUND_LIMIT = 1.05;
/** The longest miter that MapLibre draws as a bevel, in half widths: past it, a "flip bevel". */
const BEVEL_LIMIT = 2;
/** The least length of an edge of a segment, in half widths: the joins of a short one overlap. */
const MIN_EDGE_LENGTH = 0.001;
/**
 * On a globe, MapLibre cuts a line at each 1/512 of the world (`SubdivisionGranularityExpression` in
 * `vertical_perspective_projection.ts`), and only the last piece before a corner runs along the line of
 * the join. At an integer zoom below 5 that piece is so short that the values run straight up to the
 * corner. This is the length of 1/512 of the world on the screen, in pixels, below which they do so
 * here. At zoom 5 it is 32 in the middle of the view, and less nearer to a pole.
 */
const MIN_PIECE_PIXELS = 28;

const GLSL = /* glsl */ `
// The position between the start and the end of the segment (see lineSegment_getValue).
vec3 lineSegment_position;

/**
 * The line across the stroke where a join starts, in half widths from the vertex of the path: how
 * far along the segment it crosses the path (x), and how much farther for each half width to the
 * left of the path (y). The line that the join belongs to has its right and left edge at edges.
 */
vec2 lineSegment_getJoin(
  vec2 before, vec2 after, bool isCap, bool isRound, float miterLimit, vec2 edges
) {
  float beforeLength = length(before);
  float afterLength = length(after);
  if (isCap || beforeLength == 0.0 || afterLength == 0.0) {
    return vec2(0.0);
  }
  vec2 a = before / beforeLength;
  vec2 b = after / afterLength;
  float sine = a.x * b.y - a.y * b.x;
  float cosine = max(1.0 + dot(a, b), ${MIN_TURN_COSINE});
  // The tangent of half the turn: positive to the left.
  float slope = sine / cosine;
  float miter = sqrt(2.0 / cosine);
  if (miter <= miterLimit) {
    return vec2(0.0, -slope);
  }
  if (miter <= ${BEVEL_LIMIT}.0) {
    // Through the inner corner of the join and the outer corner of the segment.
    vec2 centerAndHalfWidth = 0.5 * vec2(edges.y + edges.x, edges.y - edges.x);
    return -0.5 * vec2(dot(vec2(slope, abs(slope)), centerAndHalfWidth), slope);
  }
#ifdef PATH_STYLE_OFFSET
  return vec2(0.0, -slope);
#else
  return isRound ? vec2(0.0) : vec2(0.0, -sign(sine) * cosine / max(abs(sine), 0.001));
#endif
}
`;

const GLSL_MAIN = /* glsl */ `
  {
    // The right and the left edge of the line in this stroke.
    vec2 edges = vec2(-1.0, 1.0);
#ifdef PATH_STYLE_OFFSET
    edges = (edges + sign(instanceOffsets)) / (abs(instanceOffsets * 2.0) + 1.0) - sign(instanceOffsets);
#endif
    vec2 startJoin = vec2(0.0);
    vec2 endJoin = vec2(0.0);
    bool isInPieces = project.projectionMode == PROJECTION_MODE_GLOBE &&
      project.scale * PI * cos(radians(instanceStartPositions.y)) < ${MIN_PIECE_PIXELS}.0;
    if (!path.billboard && !isInPieces) {
      bool endVertex = positions.x > 0.0;
      // Select the inputs, not the calls: one inlined projection, not two.
      vec3 otherPosition = project_position(
        endVertex ? instanceLeftPositions : instanceRightPositions,
        endVertex ? instanceLeftPositions64Low : instanceRightPositions64Low
      );
      mat3 rotationMatrix;
      mat3 rotation = project_needs_rotation(currPosition, rotationMatrix)
        ? rotationMatrix
        : mat3(1.0);
      vec3 start = endVertex ? prevPosition : currPosition;
      vec3 end = endVertex ? currPosition : nextPosition;
      vec2 before = ((start - (endVertex ? otherPosition : prevPosition)) * rotation).xy;
      vec2 segment = ((end - start) * rotation).xy;
      vec2 after = (((endVertex ? nextPosition : otherPosition) - end) * rotation).xy;
      bool isRound = path.jointType > 0.5;
      float miterLimit = isRound ? ${ROUND_LIMIT} : path.miterLimit + 1.0;
#ifdef LINE_SHAPE_GAP_CAP
      // The joins of the two lines of a gap are around the center of the gap.
      if (instanceOffsetAndCap.y != 0.0) {
        miterLimit = 1e6;
      }
#endif
      bool startCap = instanceTypes == 1.0 || instanceTypes == 3.0;
      bool endCap = instanceTypes == 2.0 || instanceTypes == 3.0;
      startJoin = lineSegment_getJoin(before, segment, startCap, isRound, miterLimit, edges);
      endJoin = lineSegment_getJoin(segment, after, endCap, isRound, miterLimit, edges);
    }
    vec2 lengths = max(
      vPathLength + startJoin.x + endJoin.x + (startJoin.y + endJoin.y) * edges, ${MIN_EDGE_LENGTH}
    );
    float start = -startJoin.x - startJoin.y * vPathPosition.x;
    float end = vPathLength + endJoin.x + endJoin.y * vPathPosition.x;
    lineSegment_position = vec3(
      (vPathPosition.y - start) / lengths.x,
      1.0 - (end - vPathPosition.y) / lengths.y,
      lengths.x - lengths.y
    );
  }
`;

const GLSL_FRAGMENT = /* glsl */ `
/** The value at a fragment, from its lineSegment_position and the values at both ends. */
float lineSegment_getValue(vec3 position, vec2 ends) {
  float along = position.z > 0.0 ? max(position.x, position.y) : min(position.x, position.y);
  return mix(ends.x, ends.y, clamp(along, 0.0, 1.0));
}
`;

const WGSL = /* wgsl */ `
fn lineSegment_getJoin(
  before: vec2<f32>, after: vec2<f32>, isCap: bool, isGap: bool, edges: vec2<f32>
) -> vec2<f32> {
  if (isCap || length(before) == 0.0 || length(after) == 0.0) {
    return vec2<f32>(0.0);
  }
  let a = normalize(before);
  let b = normalize(after);
  let sine = a.x * b.y - a.y * b.x;
  let cosine = max(1.0 + dot(a, b), ${MIN_TURN_COSINE});
  let slope = sine / cosine;
  let miter = sqrt(2.0 / cosine);
  let isRound = path.jointType > 0.5;
  // The joins of the two lines of a gap are around the center of the gap.
  if (isGap || miter <= select(path.miterLimit + 1.0, ${ROUND_LIMIT}, isRound)) {
    return vec2<f32>(0.0, -slope);
  }
  if (miter <= ${BEVEL_LIMIT}.0) {
    // Through the inner corner of the join and the outer corner of the segment.
    let centerAndHalfWidth = 0.5 * vec2<f32>(edges.y + edges.x, edges.y - edges.x);
    return -0.5 * vec2<f32>(dot(vec2<f32>(slope, abs(slope)), centerAndHalfWidth), slope);
  }
#ifdef PATH_STYLE_OFFSET
  return vec2<f32>(0.0, -slope);
#else
  return vec2<f32>(0.0, select(-sign(sine) * cosine / max(abs(sine), 0.001), 0.0, isRound));
#endif
}

fn lineSegment_getPosition(p: Attributes, position: vec2<f32>, pathLength: f32) -> vec3<f32> {
  // The right and the left edge of the line in this stroke.
  var edges = vec2<f32>(-1.0, 1.0);
  var isGap = false;
#ifdef PATH_STYLE_OFFSET
  let side = sign(instanceOffsets);
  edges = (edges + side) / (abs(instanceOffsets * 2.0) + 1.0) - side;
#ifdef LINE_SHAPE_GAP_CAP
  isGap = instanceOffsetAndCap.y != 0.0;
#endif
#endif
  var startJoin = vec2<f32>(0.0);
  var endJoin = vec2<f32>(0.0);
  let isInPieces = project.projectionMode == PROJECTION_MODE_GLOBE &&
    project.scale * PI * cos(radians(p.instanceStartPositions.y)) < ${MIN_PIECE_PIXELS}.0;
  if (path.billboard == 0 && !isInPieces) {
    let points = lineSegment_projectPoints(p, 4u);
    let rotation = project_needs_rotation(select(points[0], points[1], p.positions.x > 0.0));
    var local = mat3x3<f32>(1,0,0,0,1,0,0,0,1);
    if (rotation.needsRotation) { local = rotation.transform; }
    let before = ((points[0] - points[2]) * local).xy;
    let segment = ((points[1] - points[0]) * local).xy;
    let after = ((points[3] - points[1]) * local).xy;
    startJoin = lineSegment_getJoin(
      before, segment, p.instanceTypes == 1.0 || p.instanceTypes == 3.0, isGap, edges
    );
    endJoin = lineSegment_getJoin(
      segment, after, p.instanceTypes == 2.0 || p.instanceTypes == 3.0, isGap, edges
    );
  }
  let lengths = max(
    pathLength + startJoin.x + endJoin.x + (startJoin.y + endJoin.y) * edges, vec2<f32>(${MIN_EDGE_LENGTH})
  );
  let start = -startJoin.x - startJoin.y * position.x;
  let end = pathLength + endJoin.x + endJoin.y * position.x;
  return vec3<f32>(
    (position.y - start) / lengths.x,
    1.0 - (end - position.y) / lengths.y,
    lengths.x - lengths.y
  );
}

fn lineSegment_getValue(position: vec3<f32>, ends: vec2<f32>) -> f32 {
  let along = select(min(position.x, position.y), max(position.x, position.y), position.z > 0.0);
  return mix(ends.x, ends.y, clamp(along, 0.0, 1.0));
}
${projectPointsWGSL('lineSegment_projectPoints')}
`;

/**
 * Gives a `PathLayer` the position of each fragment along its segment, for a value that a line has
 * per distance: the color of a `line-gradient` or the image of a `line-pattern`. The vertex shader
 * passes `lineSegment_position`, and in the fragment shader `lineSegment_getValue` returns the
 * value from it and from the values at both ends of the segment.
 *
 * MapLibre GL JS gives all vertices of a join the distance of the line's vertex (`addLine` in
 * `src/data/bucket/line_bucket.ts`), so that the value goes on from one segment to the next along
 * the whole join. A miter has it on the line from its inner corner to its tip. A bevel and a round
 * join have it from the line between the inner corner and the segment's outer corner. After a turn
 * so sharp that MapLibre flips the bevel, it is on the edge of that bevel, and a round join has it
 * past the end of the segment. The joins of an offset line are around its own corner, which is on
 * the line of the miter. The lines of a gap, and an offset line after so sharp a turn, have the
 * value on that line, whatever their join. A cap has the value of the end of the line.
 *
 * MapLibre draws a segment between these two lines as two triangles. The one at the segment's right
 * edge has both ends of that edge, and the start of the left edge: the value changes from the line
 * of the start join on. The other one has both ends of the left edge, and there the value changes
 * up to the line of the end join. Along their common side they agree, so the value is the larger or
 * the smaller of the two, whichever edge is longer.
 */
export const lineSegmentPositionPlugin: ShaderPlugin = {
  name: 'lineSegment',
  module: {name: 'lineSegment', vs: GLSL, fs: GLSL_FRAGMENT, source: WGSL},
  injections: [
    // Before PathStyleExtension maps the coordinates of an offset line to the drawn stroke.
    {stage: 'vertex', target: '#main-end', order: -1, glsl: GLSL_MAIN},
    {
      stage: 'vertex',
      target: '#decl',
      wgsl: `
var<private> lineSegment_input: Attributes;
var<private> lineSegment_position: vec3<f32>;
`
    },
    {stage: 'vertex', target: '#main-start', wgsl: 'lineSegment_input = attributes;'},
    {
      stage: 'vertex',
      target: 'DECKGL_PATH_STYLE_COORDINATES',
      order: -1,
      wgsl: 'lineSegment_position = lineSegment_getPosition(lineSegment_input, *pathPosition, *pathLength);'
    }
  ]
};
