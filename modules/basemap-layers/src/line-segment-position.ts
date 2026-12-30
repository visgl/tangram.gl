// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';
import {projectPointsWGSL} from './line-style-wgsl';

/** `1 + cos(turn)` of the sharpest turn: more than 0, as a line that turns back divides by it. */
export const MIN_TURN_COSINE = 0.000002;
/** The longest miter that MapLibre draws as a bevel, in half widths: past it, a "flip bevel". */
export const BEVEL_LIMIT = 2;
/** The least length of an edge, as a part of the segment: the joins of a short segment overlap. */
const MIN_EDGE_LENGTH = 0.000001;
/** The cosine of the turn above which MapLibre adds vertices to a line. */
const SHARP_TURN_COSINE = Math.cos((75 * Math.PI) / 180).toFixed(6);
/**
 * The cosine of the turn above which MapLibre draws both segments over the inner side of the join: past a
 * miter of two half widths. Here, each segment stops at the line of the join, so dashes that end straight
 * across it are more similar.
 */
const FOLDED_TURN_COSINE = '-0.5';
/**
 * On a globe, MapLibre cuts a line at each 1/512 of the world (`SubdivisionGranularityExpression` in
 * `vertical_perspective_projection.ts`), and only the last piece before a corner runs along the line of
 * the join. At an integer zoom below 5 that piece is so short that the values run straight up to the
 * corner. This is the length of 1/512 of the world on the screen, in pixels, below which they do so
 * here. At zoom 5 it is 32 in the middle of the view, and less nearer to a pole.
 */
const MIN_PIECE_PIXELS = 28;

/** For both stages of the shader. */
const GLSL_POSITION = /* glsl */ `
/**
 * The position of a point between two vertices of the line (see lineSegment_getValue). They are at
 * ends.x and ends.y along the segment, and joins has the lines of the joins there.
 */
vec3 lineSegment_getPosition(vec2 point, vec4 joins, vec2 ends) {
  vec2 lengths = max(
    ends.y - ends.x + joins.x + joins.z + (joins.y + joins.w) * vec2(-1.0, 1.0), ${MIN_EDGE_LENGTH}
  );
  return vec3(
    (point.y - ends.x + joins.x + joins.y * point.x) / lengths.x,
    1.0 - (ends.y - point.y + joins.z + joins.w * point.x) / lengths.y,
    lengths.x - lengths.y
  );
}
`;

const GLSL = /* glsl */ `
${GLSL_POSITION}
// The position between the start and the end of the segment (see lineSegment_getValue).
vec3 lineSegment_position;
// The place in the segment: from -1 at the right edge of the line to 1 at its left edge (x), and from 0
// at the start of the segment to 1 at its end (y).
vec2 lineSegment_point;
// The lines of the start join (xy) and the end join (zw), as from lineSegment_getJoin, in these units.
// They are 0 where the segments fold (see FOLDED_TURN_COSINE).
vec4 lineSegment_joins;
// Whether the start join (x) and the end join (y) are sharp corners.
bvec2 lineSegment_isSharp;

/**
 * The line across the stroke where a join starts, in half widths from the vertex of the path: how
 * far along the segment it crosses the path (x), and how much farther for each half width to the
 * left of the path (y). The line that the join belongs to has its right and left edge at edges.
 */
vec2 lineSegment_getJoin(
  vec2 before, vec2 after, bool isCap, float jointType, float miterLimit, vec2 edges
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
  bool isRound = jointType > 0.5 && miter >= jointType;
  if (!isRound && miter <= miterLimit) {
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

bool lineSegment_isTurnAbove(vec2 before, vec2 after, bool isCap, float cosine) {
  return !isCap && dot(before, after) < cosine * length(before) * length(after);
}

/**
 * How far the vertices that MapLibre adds near the sharp corners are from both ends of the segment, or
 * 0 for none. The argument is the usual distance. All are parts of the length of the segment.
 */
vec2 lineSegment_getCorners(float usualDistance) {
  // A vertex is not before the place where the line of the join leaves the line.
  vec2 corners = max(vec2(usualDistance), abs(lineSegment_joins.yw) - lineSegment_joins.xz);
  // A segment needs room for two.
  corners *= vec2(lineSegment_isSharp) * step(0.0, usualDistance - 1e-6);
  corners.x *= 1.0 - step(1.0, 2.0 * corners.x);
  corners.y *= 1.0 - step(1.0 - corners.x, 2.0 * corners.y);
  return corners;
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
    lineSegment_isSharp = bvec2(false);
    bvec2 isFolded = bvec2(false);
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
      float jointType = path.jointType;
      float miterLimit = path.miterLimit + 1.0;
      bool startCap = instanceTypes == 1.0 || instanceTypes == 3.0;
      bool endCap = instanceTypes == 2.0 || instanceTypes == 3.0;
      startJoin = lineSegment_getJoin(before, segment, startCap, jointType, miterLimit, edges);
      endJoin = lineSegment_getJoin(segment, after, endCap, jointType, miterLimit, edges);
      lineSegment_isSharp = bvec2(
        lineSegment_isTurnAbove(before, segment, startCap, ${SHARP_TURN_COSINE}),
        lineSegment_isTurnAbove(segment, after, endCap, ${SHARP_TURN_COSINE})
      );
      isFolded = bvec2(
        lineSegment_isTurnAbove(before, segment, startCap, ${FOLDED_TURN_COSINE}),
        lineSegment_isTurnAbove(segment, after, endCap, ${FOLDED_TURN_COSINE})
      );
    }
    float center = 0.5 * (edges.y + edges.x);
    float halfWidth = max(0.5 * (edges.y - edges.x), 1e-6);
    float segmentLength = max(vPathLength, 1e-6);
    lineSegment_point = vec2((vPathPosition.x - center) / halfWidth, vPathPosition.y / segmentLength);
    lineSegment_joins = vec4(
      startJoin.x + startJoin.y * center, startJoin.y * halfWidth,
      endJoin.x + endJoin.y * center, endJoin.y * halfWidth
    ) / segmentLength;
    lineSegment_position = lineSegment_getPosition(lineSegment_point, lineSegment_joins, vec2(0.0, 1.0));
    lineSegment_joins *= vec4(not(isFolded.xxyy));
  }
`;

const GLSL_FRAGMENT = /* glsl */ `
${GLSL_POSITION}
/** The value at a fragment, from its lineSegment_position and the values at both ends. */
float lineSegment_getValue(vec3 position, vec2 ends) {
  float along = position.z > 0.0 ? max(position.x, position.y) : min(position.x, position.y);
  return mix(ends.x, ends.y, clamp(along, 0.0, 1.0));
}

/**
 * The place of a fragment along the segment, from 0 to 1, from the values of the vertex shader:
 * lineSegment_point, lineSegment_joins and the result of lineSegment_getCorners.
 */
float lineSegment_getAlong(vec2 point, vec4 joins, vec2 corners) {
  // The vertices before and after the fragment. The added ones have no join.
  vec2 ends = vec2(0.0, 1.0);
  if (corners.x > 0.0 && point.y < corners.x) {
    ends.y = corners.x;
  } else if (corners.x > 0.0) {
    ends.x = corners.x;
  }
  if (corners.y > 0.0 && point.y > 1.0 - corners.y) {
    ends.x = 1.0 - corners.y;
  } else if (corners.y > 0.0) {
    ends.y = min(ends.y, 1.0 - corners.y);
  }
  joins *= vec4(vec2(ends.x == 0.0), vec2(ends.y == 1.0));
  return lineSegment_getValue(lineSegment_getPosition(point, joins, ends), ends);
}
`;

const WGSL = /* wgsl */ `
fn lineSegment_getPosition(point: vec2<f32>, joins: vec4<f32>, ends: vec2<f32>) -> vec3<f32> {
  let lengths = max(
    ends.y - ends.x + joins.x + joins.z + (joins.y + joins.w) * vec2<f32>(-1.0, 1.0),
    vec2<f32>(${MIN_EDGE_LENGTH})
  );
  return vec3<f32>(
    (point.y - ends.x + joins.x + joins.y * point.x) / lengths.x,
    1.0 - (ends.y - point.y + joins.z + joins.w * point.x) / lengths.y,
    lengths.x - lengths.y
  );
}

fn lineSegment_getJoin(
  before: vec2<f32>, after: vec2<f32>, isCap: bool, edges: vec2<f32>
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
  let isRound = path.jointType > 0.5 && miter >= path.jointType;
  if (!isRound && miter <= path.miterLimit + 1.0) {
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

fn lineSegment_isTurnAbove(before: vec2<f32>, after: vec2<f32>, isCap: bool, cosine: f32) -> bool {
  return !isCap && dot(before, after) < cosine * length(before) * length(after);
}

fn lineSegment_getCorners(usualDistance: f32) -> vec2<f32> {
  var corners = max(vec2<f32>(usualDistance), abs(lineSegment_joins.yw) - lineSegment_joins.xz);
  corners *= vec2<f32>(lineSegment_isSharp) * step(0.0, usualDistance - 1e-6);
  corners.x *= 1.0 - step(1.0, 2.0 * corners.x);
  corners.y *= 1.0 - step(1.0 - corners.x, 2.0 * corners.y);
  return corners;
}

/** Sets the variables of the vertex shader. */
fn lineSegment_update(p: Attributes, position: vec2<f32>, pathLength: f32) {
  // The right and the left edge of the line in this stroke.
  var edges = vec2<f32>(-1.0, 1.0);
#ifdef PATH_STYLE_OFFSET
  let side = sign(instanceOffsets);
  edges = (edges + side) / (abs(instanceOffsets * 2.0) + 1.0) - side;
#endif
  var startJoin = vec2<f32>(0.0);
  var endJoin = vec2<f32>(0.0);
  lineSegment_isSharp = vec2<bool>(false);
  var isFolded = vec2<bool>(false);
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
    let startCap = p.instanceTypes == 1.0 || p.instanceTypes == 3.0;
    let endCap = p.instanceTypes == 2.0 || p.instanceTypes == 3.0;
    startJoin = lineSegment_getJoin(before, segment, startCap, edges);
    endJoin = lineSegment_getJoin(segment, after, endCap, edges);
    lineSegment_isSharp = vec2<bool>(
      lineSegment_isTurnAbove(before, segment, startCap, ${SHARP_TURN_COSINE}),
      lineSegment_isTurnAbove(segment, after, endCap, ${SHARP_TURN_COSINE})
    );
    isFolded = vec2<bool>(
      lineSegment_isTurnAbove(before, segment, startCap, ${FOLDED_TURN_COSINE}),
      lineSegment_isTurnAbove(segment, after, endCap, ${FOLDED_TURN_COSINE})
    );
  }
  let center = 0.5 * (edges.y + edges.x);
  let halfWidth = max(0.5 * (edges.y - edges.x), 1e-6);
  let segmentLength = max(pathLength, 1e-6);
  lineSegment_point = vec2<f32>((position.x - center) / halfWidth, position.y / segmentLength);
  lineSegment_joins = vec4<f32>(
    startJoin.x + startJoin.y * center, startJoin.y * halfWidth,
    endJoin.x + endJoin.y * center, endJoin.y * halfWidth
  ) / segmentLength;
  lineSegment_position = lineSegment_getPosition(lineSegment_point, lineSegment_joins, vec2<f32>(0.0, 1.0));
  lineSegment_joins *= vec4<f32>(!isFolded.xxyy);
}

fn lineSegment_getValue(position: vec3<f32>, ends: vec2<f32>) -> f32 {
  let along = select(min(position.x, position.y), max(position.x, position.y), position.z > 0.0);
  return mix(ends.x, ends.y, clamp(along, 0.0, 1.0));
}

fn lineSegment_getAlong(point: vec2<f32>, joins: vec4<f32>, corners: vec2<f32>) -> f32 {
  var ends = vec2<f32>(0.0, 1.0);
  if (corners.x > 0.0 && point.y < corners.x) {
    ends.y = corners.x;
  } else if (corners.x > 0.0) {
    ends.x = corners.x;
  }
  if (corners.y > 0.0 && point.y > 1.0 - corners.y) {
    ends.x = 1.0 - corners.y;
  } else if (corners.y > 0.0) {
    ends.y = min(ends.y, 1.0 - corners.y);
  }
  let isEnd = vec4<f32>(vec2<f32>(f32(ends.x == 0.0)), vec2<f32>(f32(ends.y == 1.0)));
  return lineSegment_getValue(lineSegment_getPosition(point, joins * isEnd, ends), ends);
}
${projectPointsWGSL('lineSegment_projectPoints')}
`;

/**
 * Gives a `PathLayer` the position of each fragment along its segment, for a value that a line has
 * per distance: the color of a `line-gradient`, the image of a `line-pattern`, or the dashes. The
 * vertex shader passes `lineSegment_position`, and in the fragment shader `lineSegment_getValue`
 * returns the value from it and from the values at both ends of the segment.
 *
 * MapLibre GL JS gives all vertices of a join the distance of the line's vertex (`addLine` in
 * `src/data/bucket/line_bucket.ts`), so that the value goes on from one segment to the next along
 * the whole join. A miter has it on the line from its inner corner to its tip. A bevel and a round
 * join have it from the line between the inner corner and the segment's outer corner. After a turn
 * so sharp that MapLibre flips the bevel, it is on the edge of that bevel, and a round join has it
 * past the end of the segment. The joins of an offset line are around its own corner, which is on
 * the line of the miter. After so sharp a turn, an offset line has the value on that line, whatever
 * its join. A cap has the value of the end of the line.
 *
 * MapLibre draws a segment between these two lines as two triangles. The one at the segment's right
 * edge has both ends of that edge, and the start of the left edge: the value changes from the line
 * of the start join on. The other one has both ends of the left edge, and there the value changes
 * up to the line of the end join. Along their common side they agree, so the value is the larger or
 * the smaller of the two, whichever edge is longer.
 *
 * MapLibre adds a vertex before and after a sharp corner, so that the values are slanted only between
 * it and the corner. A line with a gradient or a pattern has these vertices in its path (see
 * `addCornerVertices`). Dashes get them in the fragment shader: `lineSegment_getAlong` takes the part of
 * the segment that a fragment is in. The path and its attributes stay as they are.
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
var<private> lineSegment_point: vec2<f32>;
var<private> lineSegment_joins: vec4<f32>;
var<private> lineSegment_isSharp: vec2<bool>;
`
    },
    {stage: 'vertex', target: '#main-start', wgsl: 'lineSegment_input = attributes;'},
    {
      stage: 'vertex',
      target: 'DECKGL_PATH_STYLE_COORDINATES',
      order: -1,
      wgsl: 'lineSegment_update(lineSegment_input, *pathPosition, *pathLength);'
    }
  ]
};
