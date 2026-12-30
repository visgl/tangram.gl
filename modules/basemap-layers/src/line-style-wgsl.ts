// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';

/**
 * Whether a path offsets its lines (`PATH_STYLE_OFFSET`). WebGPU guarantees only 16 inter-stage
 * locations, so the plugins below take a variable only where they need one.
 */
export function hasPathOffset(layer: Layer): boolean {
  return (layer.props?.extensions ?? []).some(extension =>
    Boolean((extension.opts as {offset?: boolean} | undefined)?.offset)
  );
}

/**
 * How far a fragment is past the cut of a bevel or a flip bevel (see `JOINT_CUT`): more than 0 is cut. At a
 * bevel, it is in the units of the fade of `LineBlurExtension`: MapLibre fades the triangle from the cut to
 * the inner corner as the width of the line. A flip bevel has no fade, so its values are large.
 */
const JOINT_CUT_WGSL = /* wgsl */ `
fn lineShape_cut(a: vec2<f32>, b: vec2<f32>, delta: vec2<f32>, cap: bool) -> f32 {
  if (cap || length(a) == 0.0 || length(b) == 0.0) {
    return -1.0;
  }
  let first = normalize(a);
  let second = normalize(b);
  let sine = sqrt(max(0.5 + 0.5 * dot(first, second), 0.0));
  let miter = 1.0 / max(sine, 0.001);
  let isRound = path.jointType > 0.5 && miter >= path.jointType;
  let outward = first - second;
  if (isRound || miter <= path.miterLimit + 1.0 || length(outward) == 0.0) {
    return -1.0;
  }
  let beyond = dot(delta, normalize(outward));
  return select(2.0 * (beyond - sine) / (sine + miter), beyond * 1e4 - 1.0, miter > 2.0);
}
`;

/**
 * Projects the first `count` of these points: segment start, segment end, and the points before and
 * after the segment.
 *
 * A GPU compiler inlines each projection call, and each copy makes the first visit slower: on Metal
 * a street line pipeline needs 1.4 s with ten copies. A loop needs one copy, but the compiler
 * unrolls a loop with a constant limit. The joint type is not negative, but the compiler cannot know
 * this.
 */
export function projectPointsWGSL(name: string): string {
  return /* wgsl */ `fn ${name}(p: Attributes, count: u32) -> array<vec3<f32>, 4> {
  var points = array<vec3<f32>, 4>(
    p.instanceStartPositions, p.instanceEndPositions, p.instanceLeftPositions, p.instanceRightPositions
  );
  var low = array<vec3<f32>, 4>(
    p.instanceStartPositions64Low, p.instanceEndPositions64Low,
    p.instanceLeftPositions64Low, p.instanceRightPositions64Low
  );
  let limit = count + u32(path.jointType < 0.0);
  for (var i = 0u; i < limit; i++) {
    points[i] = project_position_vec3_f64(points[i], low[i]);
  }
  return points;
}`;
}

/**
 * Keep the cap extension out of the length that sets the dash phase. `LineOffsetExtension` draws the
 * joins of an offset path, so the cut of this plugin needs no inter-stage location there.
 */
export function getLineShapeWGSL(offset: boolean): ShaderPlugin {
  return {
    name: 'lineShape',
    module: {
      name: 'lineShape',
      source: /* wgsl */ `
${JOINT_CUT_WGSL}
${projectPointsWGSL('lineShape_projectPoints')}
`
    },
    interStageVariables: offset ? {} : {lineShape_distance: {type: 'vec2<f32>'}},
    injections: {
      // Both stages share one module scope. An offset path keeps the cut zero.
      'wgsl:vs:#decl': 'var<private> lineShape_input: Attributes; var<private> lineShape_width: f32;' +
        (offset ? ' var<private> lineShape_distance: vec2<f32>;' : ''),
      'wgsl:vs:#main-start': 'lineShape_input = attributes;',
      'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': 'lineShape_width = halfWidth;',
      'wgsl:vs:DECKGL_FILTER_GL_POSITION': /* wgsl */ `
{
  let p = lineShape_input;
  let width = lineShape_width;
  if (path.billboard == 0 && width > 0.0) {
#ifdef PATH_STYLE_OFFSET
    let points = lineShape_projectPoints(p, 2u);
#else
    let points = lineShape_projectPoints(p, 4u);
#endif
    let start = points[0];
    let end = points[1];
    let first = p.instanceTypes == 1.0 || p.instanceTypes == 3.0;
    let last = p.instanceTypes == 2.0 || p.instanceTypes == 3.0;
    let atEnd = p.positions.x > 0.0;
    let rotation = project_needs_rotation(select(start, end, atEnd));
    var local = mat3x3<f32>(1,0,0,0,1,0,0,0,1);
    if (rotation.needsRotation) { local = rotation.transform; }
    let segment = ((end - start) * local).xy;
    if (path.capType < 0.0 && length(segment) > 0.0 && select(first, last, atEnd)) {
      var reach = width;
#ifdef PATH_STYLE_OFFSET
      reach /= abs(instanceOffsets * 2.0) + 1.0;
#endif
      let extension = local * vec3<f32>(normalize(segment) * select(-reach, reach, atEnd), 0.0);
      let clip = project.viewProjectionMatrix * vec4<f32>(extension, 0.0);
      // The depth of WebGPU, as in \`project_common_position_to_clipspace\`.
      *position += vec4<f32>(clip.xy, (clip.z + clip.w) * 0.5, clip.w);
    }
#ifndef PATH_STYLE_OFFSET
    let left = points[2];
    let right = points[3];
    lineShape_distance = vec2<f32>(
      lineShape_cut(((start-left)*local).xy, segment, ((geometry.position.xyz-start)*local).xy / width, first),
      lineShape_cut(segment, ((right-end)*local).xy, ((geometry.position.xyz-end)*local).xy / width, last)
    );
  } else {
    // Not cut: a billboard.
    lineShape_distance = vec2<f32>(-1.0);
#endif
  }
}
`,
      'wgsl:fs:DECKGL_PATH_STYLE_COLOR': 'if (any(lineShape_distance > vec2<f32>(0.0))) { discard; }'
    }
  };
}

/**
 * PathLayer already extends its WebGPU geometry by half a device pixel for antialiasing.
 * A layer-wide blur is a uniform, which needs no inter-stage variable.
 */
export function getLineBlurWGSL(perFeature: boolean): ShaderPlugin {
  return {
    name: 'lineBlur',
    module: {
      name: 'lineBlur',
      source: /* wgsl */ `
struct LineBlurUniforms { blur: f32 };
@group(0) @binding(auto) var<uniform> lineBlur: LineBlurUniforms;
`,
      uniformTypes: {blur: 'f32'}
    },
    vertexInputs: perFeature ? {instanceLineBlur: 'f32'} : {},
    interStageVariables: perFeature ? {lineBlur_blur: {type: 'f32'}} : {},
    injections: {
      ...(perFeature && {
        // `ZoomPaintExtension` blends this value between two zoom steps.
        'wgsl:vs:#decl': 'var<private> lineBlur_pixels: f32;',
        'wgsl:vs:#main-start': 'lineBlur_pixels = instanceLineBlur;',
        'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES':
          'lineBlur_blur = lineBlur_pixels * project.devicePixelRatio;'
      }),
      'wgsl:fs:#decl': 'var<private> lineBlur_edge: f32; var<private> lineBlur_halfWidth: f32;' +
        (perFeature ? '' : ' var<private> lineBlur_blur: f32;'),
      // Evaluate derivatives before PathLayer discards fragments outside the stroke.
      'wgsl:fs:#main-start': (perFeature ? '' : /* wgsl */ `
lineBlur_blur = lineBlur.blur * project.devicePixelRatio;
`) + /* wgsl */ `
#ifdef ANTIALIASING
{
  let x = varyings.vPathPosition.x;
  let corner = length(varyings.vCornerOffset);
  lineBlur_halfWidth = 1.0 / max(length(vec2<f32>(dpdx(x), dpdy(x))), 1e-6);
  let bodyPixels = (1.0 - abs(x)) * lineBlur_halfWidth;
  let normal = varyings.vCornerOffset / max(corner, 1e-6);
  let slope = vec2<f32>(dot(normal, dpdx(varyings.vCornerOffset)), dot(normal, dpdy(varyings.vCornerOffset)));
  let cornerPixels = (1.0 - corner) / max(length(slope), 1e-6);
  let outside = varyings.vPathPosition.y < 0.0 || varyings.vPathPosition.y > varyings.vPathLength;
  lineBlur_edge = select(bodyPixels, min(bodyPixels, cornerPixels), outside && varyings.vJointType > 0.5);
}
#endif
`,
      'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
#ifdef ANTIALIASING
{
  if (pathCoverage > 0.0 && picking.isActive <= 0.5) {
    var edge = lineBlur_edge;
#ifdef LINE_SHAPE_CUTS
#ifndef PATH_STYLE_OFFSET
    // The cut edge of a bevel fades too.
    edge = min(edge, -max(lineShape_distance.x, lineShape_distance.y) * lineBlur_halfWidth);
#endif
#endif
    let fade = clamp((edge + 0.5) / (lineBlur_blur + 1.0), 0.0, 1.0);
    (*color).a *= fade / pathCoverage;
  }
}
#endif
`
    }
  };
}

/**
 * The shader of `LineDashExtension`: see its GLSL. A row of the dash table holds `rowLength` vectors:
 * a header, and two dash intervals in each other vector. The header links to two of `maxRows` rows.
 */
export const createLineDashWGSL = (rowLength: number, maxRows: number): ShaderPlugin => ({
  name: 'lineDash',
  module: {
    name: 'lineDash',
    uniformTypes: {scale: 'f32', fromScale: 'f32', share: 'f32', cornerPixels: 'f32'},
    source: /* wgsl */ `
struct LineDashUniforms {
  scale: f32,
  fromScale: f32,
  share: f32,
  cornerPixels: f32,
};
@group(0) @binding(auto) var<uniform> lineDash: LineDashUniforms;
@group(0) @binding(auto) var<storage, read> lineDash_patterns: array<vec4<f32>>;

fn lineDash_mod(value: f32, period: f32) -> f32 {
  return value - floor(value / period) * period;
}

fn lineDash_getDistance(position: f32, interval: vec2<f32>, period: f32) -> f32 {
  let delta = vec2<f32>(interval.x - position, position - interval.y);
  return min(max(max(delta.x, delta.y), 0.0), min(delta.x, delta.y) + period);
}

fn lineDash_getPattern(
  row: i32, header: vec4<f32>, start: f32, along: f32, capLength: f32, isRound: bool
) -> vec3<f32> {
  let period = header.y;
  let position = lineDash_mod(lineDash_mod(start, period) + along, period);
  var toDash = period;
  var toGap = period;
  var caps = 0.0;
  var previousEnd = 0.0;
  for (var index = 0; index < i32(header.x); index++) {
    let pair = lineDash_patterns[row * ${rowLength} + 1 + index / 2];
    let interval = select(pair.xy, pair.zw, index % 2 == 1);
    if (isRound || interval.y > interval.x) {
      toDash = min(toDash, lineDash_getDistance(position, interval, period));
    }
    if (interval.x > previousEnd) {
      let gap = vec2<f32>(previousEnd, interval.x);
      toGap = min(toGap, lineDash_getDistance(position, gap, period));
      caps += min(gap.y - gap.x, capLength);
    }
    previousEnd = interval.y;
  }
  if (period > previousEnd) {
    toGap = min(toGap, lineDash_getDistance(position, vec2<f32>(previousEnd, period), period));
    caps += min(period - previousEnd, capLength);
  }
  return vec3<f32>(toDash, toGap, clamp((header.z + caps) / period, 0.0, 1.0));
}

fn lineDash_getDepth(pattern: vec3<f32>, period: f32, across: f32, isRound: bool) -> f32 {
  var depth = select(pattern.y, -pattern.x, pattern.x > 0.0);
  if (isRound) {
    depth = select(
      length(vec2<f32>(pattern.y, 1.0 - abs(across))),
      1.0 - length(vec2<f32>(pattern.x, across)),
      pattern.x > 0.0
    );
  }
  return clamp(depth / period, -0.5, 0.5);
}

fn lineDash_update(across: f32) {
  let along =
    lineDash_segment.y * lineSegment_getAlong(lineDash_point, lineDash_joins, lineDash_corners);
  let pixelSize = max(
    lineDash_segment.y * length(vec2<f32>(dpdx(lineDash_point.y), dpdy(lineDash_point.y))), 1e-4
  );
  let isRound = path.capType > 0.5;
  let capLength = select(0.0, 2.0 * sqrt(max(1.0 - across * across, 0.0)), isRound);
  let row = i32(lineDash_segment.z);
  lineDash_coverage = select(1.0, 0.0, row < 0);
  lineDash_duty = 1.0;
  lineDash_dutyWeight = 0.0;
  if (row <= 0) {
    return;
  }
  let header = lineDash_patterns[row * ${rowLength}];
  let period = header.y;
  let pattern = lineDash_getPattern(row, header, lineDash_segment.x, along, capLength, isRound);
  var depth = lineDash_getDepth(pattern, period, across, isRound);
  lineDash_duty = pattern.z;
  let fromScale = lineDash.fromScale;
  let below = floor(header.w / ${maxRows}.0);
  let fromRow = i32(select(header.w - below * ${maxRows}.0, below, fromScale > 1.0));
  let fromHeader = lineDash_patterns[fromRow * ${rowLength}];
  let ownPeriod = select(1e9, period, header.z < period);
  let fromPeriod = select(1e9, fromHeader.y, fromHeader.z < fromHeader.y);
  var pixels = pixelSize / ownPeriod;
  if (lineDash.share < 1.0) {
    let fromPattern = lineDash_getPattern(
      fromRow, fromHeader, lineDash_segment.x / fromScale, along / fromScale, capLength, isRound
    );
    let fromDepth = lineDash_getDepth(fromPattern, fromHeader.y, across, isRound);
    depth = mix(fromDepth, depth, lineDash.share);
    lineDash_duty = mix(fromPattern.z, pattern.z, lineDash.share);
    pixels = max(pixels, pixelSize / (fromScale * fromPeriod));
  }
  if (picking.isActive > 0.5) {
    lineDash_coverage = step(0.0, depth);
    return;
  }
  let softness = max(lineDash_segment.w / min(ownPeriod, fromPeriod), pixels);
  lineDash_coverage = smoothstep(-softness, softness, depth);
  lineDash_dutyWeight = smoothstep(1.0, 2.0, pixels);
}
`
  },
  vertexInputs: {instanceLineDashes: 'vec4<f32>'},
  interStageVariables: {
    lineDash_segment: {type: 'vec4<f32>', interpolation: 'flat'},
    // Not from `vPathPosition`: at a join, other extensions change it.
    lineDash_point: {type: 'vec2<f32>'},
    lineDash_joins: {type: 'vec4<f32>', interpolation: 'flat'},
    lineDash_corners: {type: 'vec2<f32>', interpolation: 'flat'}
  },
  injections: {
    'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': /* wgsl */ `
  lineDash_point = lineSegment_point;
  lineDash_joins = lineSegment_joins *
    select(vec4<f32>(1.0), vec4<f32>(!lineSegment_isSharp.xxyy), lineDash.cornerPixels == 0.0);
  lineDash_corners =
    lineSegment_getCorners(lineDash.cornerPixels / max(instanceLineDashes.y * lineDash.scale, 1e-6));
  if (instanceLineDashes.z > 0.0) {
    lineDash_segment = vec4<f32>(
      instanceLineDashes.xy * lineDash.scale / instanceLineDashes.z, instanceLineDashes.w,
      1.0 / (project.devicePixelRatio * instanceLineDashes.z)
    );
  } else {
    lineDash_segment = vec4<f32>(0.0, 0.0, -instanceLineDashes.w, 0.0);
  }
`,
    'wgsl:fs:#decl':
      'var<private> lineDash_coverage: f32; var<private> lineDash_duty: f32;' +
      ' var<private> lineDash_dutyWeight: f32;',
    'wgsl:fs:#main-start': /* wgsl */ `
#ifdef LINE_OFFSET_ENABLED
  let lineDash_across = lineOffset_across;
#else
  // As in MapLibre, 1 is the edge of a stroke that is half a pixel wider. PathLayer draws this
  // stroke, but keeps the coordinates of the line.
  let lineDash_x = varyings.vPathPosition.x;
  let lineDash_across =
    lineDash_x / (1.0 + 0.5 * length(vec2<f32>(dpdx(lineDash_x), dpdy(lineDash_x))));
#endif
  lineDash_update(lineDash_across);
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
if (lineDash_segment.z != 0.0) {
  let coverage = mix(lineDash_coverage, lineDash_duty, lineDash_dutyWeight);
  if (coverage <= 0.0) { discard; }
  (*color).a *= coverage;
}
`
  }
});
