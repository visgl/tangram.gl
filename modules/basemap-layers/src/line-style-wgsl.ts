// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';

/**
 * Whether a path offsets its lines (`PATH_STYLE_OFFSET`). WebGPU guarantees 16 inter-stage
 * locations, which an offset, dashed path can fill, so the plugins below take a location only
 * where they need one.
 */
export function hasPathOffset(layer: Layer): boolean {
  return (layer.props?.extensions ?? []).some(extension =>
    Boolean((extension.opts as {offset?: boolean} | undefined)?.offset)
  );
}

/** Use a different function name for each extension. Both can be active on one path. */
function getJointCutWGSL(name: string): string {
  return /* wgsl */ `fn ${name}(a: vec2<f32>, b: vec2<f32>, delta: vec2<f32>, cap: bool) -> f32 {
  if (cap || path.jointType > 0.5 || length(a) == 0.0 || length(b) == 0.0) {
    return -1.0;
  }
  let first = normalize(a);
  let second = normalize(b);
  let sine = sqrt(max(0.5 + 0.5 * dot(first, second), 0.0));
  let miter = 1.0 / max(sine, 0.001);
  let outward = first - second;
  if (miter <= path.miterLimit + 1.0 || length(outward) == 0.0) {
    return -1.0;
  }
  return dot(delta, normalize(outward)) - select(sine, 0.0, miter > 2.0);
}`;
}

/**
 * Projects the first `count` of these points: segment start, segment end, and the points before and
 * after the segment.
 *
 * A GPU compiler inlines each projection call, and each copy makes the first visit slower: on Metal
 * a street line pipeline needs 1.4 s with ten copies. A loop needs one copy, but the compiler
 * unrolls a loop with a constant limit. The joint type is 0 or 1, but the compiler cannot know this.
 */
function projectPointsWGSL(name: string): string {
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
 * Keep the cap extension out of the length that sets the dash phase. An offset path keeps its
 * cut in `lineOffsetWGSL`, so the cut of this plugin needs no inter-stage location there.
 */
export function getLineShapeWGSL(offset: boolean): ShaderPlugin {
  return {
    name: 'lineShape',
    module: {
      name: 'lineShape',
      source: /* wgsl */ `
struct LineShapeUniforms { squareCap: f32 };
@group(0) @binding(auto) var<uniform> lineShape: LineShapeUniforms;

${getJointCutWGSL('lineShape_cut')}
${projectPointsWGSL('lineShape_projectPoints')}
`,
      uniformTypes: {squareCap: 'f32'}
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
    if (lineShape.squareCap > 0.5 && length(segment) > 0.0 && select(first, last, atEnd)) {
      var reach = width;
#ifdef PATH_STYLE_OFFSET
      reach /= abs(instanceOffsets * 2.0) + 1.0;
      if (instanceOffsetAndCap.y != 0.0) { reach = project_pixel_size_float(abs(instanceOffsetAndCap.y)); }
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
 * A layer-wide blur without an offset is a uniform, which needs no inter-stage location.
 */
export function getLineBlurWGSL(perFeature: boolean, offset = false): ShaderPlugin {
  const varying = perFeature || offset;
  return {
    name: 'lineBlur',
    module: {
      name: 'lineBlur',
      source: /* wgsl */ `
struct LineBlurUniforms { blur: f32, gapOffset: f32, gapSide: f32 };
@group(0) @binding(auto) var<uniform> lineBlur: LineBlurUniforms;
`,
      uniformTypes: {blur: 'f32', gapOffset: 'f32', gapSide: 'f32'}
    },
    vertexInputs: perFeature ? {instanceLineBlur: 'f32'} : {},
    interStageVariables: varying ? {lineBlur_values: {type: offset ? 'vec4<f32>' : 'vec3<f32>'}} : {},
    injections: {
      // `lineOffsetWGSL` sets the radius. It shares the location of the blur values.
      ...(offset && {'wgsl:vs:#decl': 'var<private> lineOffset_radius: f32;'}),
      'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': /* wgsl */ `
{
  var center = 0.0;
  var side = 0.0;
#ifdef PATH_STYLE_OFFSET
  let radius = halfWidth * project.scale / (abs(instanceOffsets * 2.0) + 1.0);
  if (radius > 0.0) {
    center = 2.0 * instanceOffsets - lineBlur.gapOffset / radius;
    if (abs(center) * radius > 0.001) { side = lineBlur.gapSide; }
  }
#endif
  let blur = ${perFeature ? 'instanceLineBlur' : 'lineBlur.blur'} * project.devicePixelRatio;
  lineBlur_values = ${offset ? 'vec4<f32>(blur, center, side, lineOffset_radius)' : 'vec3<f32>(blur, center, side)'};
}
`,
      // Both stages share one module scope. Without a location, the vertex value is unused.
      'wgsl:fs:#decl': 'var<private> lineBlur_edge: f32;' +
        (varying ? '' : ' var<private> lineBlur_values: vec3<f32>;'),
      // Evaluate derivatives before PathLayer discards fragments outside the stroke.
      'wgsl:fs:#main-start': (varying ? '' : /* wgsl */ `
lineBlur_values = vec3<f32>(lineBlur.blur * project.devicePixelRatio, 0.0, 0.0);
`) + /* wgsl */ `
#ifdef ANTIALIASING
{
  let x = varyings.vPathPosition.x;
  let corner = length(varyings.vCornerOffset);
  let bodyPixels = (1.0 - abs(x)) / max(length(vec2<f32>(dpdx(x), dpdy(x))), 1e-6);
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
  if (lineBlur_values.z * (pathPosition.x - lineBlur_values.y) > 0.0) { discard; }
  if (pathCoverage > 0.0 && picking.isActive <= 0.5) {
    let fade = clamp((lineBlur_edge + 0.5) / (lineBlur_values.x + 1.0), 0.0, 1.0);
    (*color).a *= fade / pathCoverage;
  }
}
#endif
`
    }
  };
}

/**
 * A negative gap encodes the row of the dash table and disables PathStyle's single interval.
 * A row holds `rowLength` vectors: a header and two dash intervals in each other vector.
 */
export const createLineDashWGSL = (rowLength: number): ShaderPlugin => ({
  name: 'lineDash',
  module: {
    name: 'lineDash',
    source: '@group(0) @binding(auto) var<storage, read> lineDash_patterns: array<vec4<f32>>;'
  },
  injections: {
    // Reuse PathStyle's varyings. A dashed, offset path already uses all 16 locations.
    'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': /* wgsl */ `
#ifdef DASH_MODE_PATH
  if (instanceDashArrays.y < 0.0) {
    pathStyle_dashArray.y = instanceDashArrays.y;
    pathStyle_dashOffset = pathStyle_mod(offsetAndLength.x, max(pathStyle_dashArray.x, 0.0001));
  }
#endif
`,
    'wgsl:fs:#decl': 'var<private> lineDash_coverage: f32;',
    'wgsl:fs:#main-start': /* wgsl */ `
#ifdef DASH_MODE_PATH
{
  lineDash_coverage = 1.0;
  let row = i32(-pathStyle_dashArray.y - 1.0);
  let period = pathStyle_dashArray.x;
  let along = clamp(varyings.vDashSegment.x, 0.0, varyings.vDashSegment.y) + pathStyle_dashOffset;
  let filterWidth = max(fwidth(along), 0.0001);
  let x = varyings.vPathPosition.x;
  let rounded = path.capType > 0.5;
  var nearest = period;
  var duty = 1.0;
  if (row >= 0 && period > 0.0) {
    let header = lineDash_patterns[row * ${rowLength}];
    let scale = period / header.y;
    let phase = pathStyle_mod(along, period);
    let low = phase - 0.5 * filterWidth;
    let high = phase + 0.5 * filterWidth;
    // Integrate full cycles and the two partial cycles at the filter edges.
    var covered = (floor(high / period) - floor(low / period)) * header.z * scale;
    let edges = vec2<f32>(pathStyle_mod(low, period), pathStyle_mod(high, period));
    var inDash = false;
    let span = 2.0 * sqrt(max(1.0 - x * x, 0.0));
    var previous = 0.0;
    var caps = 0.0;
    for (var index = 0; index < i32(header.x); index++) {
      let pair = lineDash_patterns[row * ${rowLength} + 1 + index / 2];
      let interval = select(pair.xy, pair.zw, index % 2 == 1) * scale;
      let delta = vec2<f32>(interval.x - phase, phase - interval.y);
      if (rounded) {
        nearest = min(nearest, min(max(max(delta.x, delta.y), 0.0), min(delta.x, delta.y) + period));
        caps += min(interval.x - previous, span);
        previous = interval.y;
      } else {
        let lengths = clamp(edges - interval.x, vec2<f32>(0.0), vec2<f32>(interval.y - interval.x));
        covered += lengths.y - lengths.x;
        inDash = inDash || (interval.y > interval.x && all(delta <= vec2<f32>(0.0)));
      }
    }
    if (rounded) {
      duty = clamp((header.z * scale + caps + min(max(period - previous, 0.0), span)) / period, 0.0, 1.0);
    } else {
      lineDash_coverage = select(clamp(covered / filterWidth, 0.0, 1.0), select(0.0, 1.0, inDash), picking.isActive > 0.5);
    }
  }
  let radius = length(vec2<f32>(nearest, x));
  // The GLSL dash cap reaches the padded stroke edge. WebGPU pads the vertices
  // without changing the coordinates, so add that half pixel to the radius here.
  var reach = 1.0;
#ifndef PATH_STYLE_OFFSET
  reach += 0.5 * length(vec2<f32>(dpdx(x), dpdy(x)));
#endif
  let edge = (reach - radius) / max(fwidth(radius), 1e-6);
  if (row >= 0 && period > 0.0 && rounded) {
    let fade = select(1.0, smoothedge(0.0, edge), nearest > 0.0);
    lineDash_coverage = select(mix(fade, duty, smoothstep(period, 2.0 * period, filterWidth)),
      select(0.0, 1.0, radius <= 1.0), picking.isActive > 0.5);
  }
}
#endif
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
#ifdef DASH_MODE_PATH
  if (lineDash_coverage <= 0.0) { discard; }
  if (path.capType > 0.5 && pathCoverage > 0.0) {
    (*color).a *= min(lineDash_coverage / pathCoverage, 1.0);
  } else {
    (*color).a *= lineDash_coverage;
  }
#endif
`
  }
});

/**
 * Puts the four dash values of deck.gl's `PathStyleExtension` in one inter-stage location instead
 * of three. A dashed path with an offset or a gradient otherwise leaves no location for an
 * extension of the application, such as `MaskExtension`.
 */
export function packPathStyleDashWGSL(plugin: ShaderPlugin): ShaderPlugin {
  const {pathStyle_dashArray, pathStyle_dashOffset, pathStyle_dashPathLength, ...interStageVariables} =
    plugin.interStageVariables ?? {};
  if (!pathStyle_dashArray || !pathStyle_dashOffset || !pathStyle_dashPathLength) {
    return plugin;
  }
  const injections = plugin.injections as Record<string, string>;
  return {
    ...plugin,
    interStageVariables: {...interStageVariables, pathStyle_dash: {type: 'vec4<f32>'}},
    injections: {
      ...injections,
      // LineDashExtension changes the values after PathStyleExtension, in an earlier hook.
      'wgsl:vs:DECKGL_FILTER_GL_POSITION':
        'pathStyle_dash = vec4<f32>(pathStyle_dashArray, pathStyle_dashOffset, pathStyle_dashPathLength);',
      // Both stages share one module scope.
      'wgsl:fs:#decl': /* wgsl */ `
var<private> pathStyle_dashArray: vec2<f32>;
var<private> pathStyle_dashOffset: f32;
var<private> pathStyle_dashPathLength: f32;
${injections['wgsl:fs:#decl']}`,
      'wgsl:fs:#main-start': /* wgsl */ `
pathStyle_dashArray = pathStyle_dash.xy;
pathStyle_dashOffset = pathStyle_dash.z;
pathStyle_dashPathLength = pathStyle_dash.w;
${injections['wgsl:fs:#main-start']}`
    }
  };
}

/**
 * Test the actual offset joins instead of the wider path that encloses the stroke.
 * `getLineBlurWGSL` gives `lineOffset_radius` to the fragments, with its own values.
 */
export const lineOffsetWGSL: ShaderPlugin = {
  name: 'lineOffset',
  module: {
    name: 'lineOffset',
    source: /* wgsl */ `
struct LineOffsetUniforms { capRing: f32 };
@group(0) @binding(auto) var<uniform> lineOffset: LineOffsetUniforms;

${getJointCutWGSL('lineOffset_cut')}
${projectPointsWGSL('lineOffset_projectPoints')}
fn lineOffset_corner(a: vec2<f32>, b: vec2<f32>) -> vec2<f32> {
  let scale = 1.0 + dot(a, b);
  let axis = select(a, (a + b) / max(scale, 0.000002), scale > 0.000002);
  return vec2<f32>(axis.y, -axis.x);
}
`,
    uniformTypes: {capRing: 'f32'}
  },
  interStageVariables: {
    lineOffset_delta: {type: 'vec4<f32>'},
    lineOffset_limits: {type: 'vec4<f32>'}
  },
  injections: {
    'wgsl:vs:#decl': 'var<private> instanceOffsets: f32; var<private> lineOffset_input: Attributes;',
    'wgsl:vs:#main-start': 'instanceOffsets = instanceOffsetAndCap.x; lineOffset_input = attributes;',
    'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': /* wgsl */ `
{
  let p = lineOffset_input;
  let center = 2.0 * instanceOffsets;
  let width = halfWidth / (abs(center) + 1.0);
  if (path.billboard == 0 && width > 0.0) {
    let points = lineOffset_projectPoints(p, 4u);
    let start = points[0];
    let end = points[1];
    let left = points[2];
    let right = points[3];
    let rotation = project_needs_rotation(select(start, end, p.positions.x > 0.0));
    var local = mat3x3<f32>(1,0,0,0,1,0,0,0,1);
    if (rotation.needsRotation) { local = rotation.transform; }
    let before = ((start - left) * local).xy;
    let after = ((right - end) * local).xy;
    let segment = ((end - start) * local).xy;
    let dir = normalize(segment);
    let first = p.instanceTypes == 1.0 || p.instanceTypes == 3.0 || length(before) == 0.0;
    let last = p.instanceTypes == 2.0 || p.instanceTypes == 3.0 || length(after) == 0.0;
    let a = select(normalize(before), dir, first);
    let b = select(normalize(after), dir, last);
    let ring = lineOffset.capRing > 0.5;
    let edge = project_pixel_size_float(instanceOffsetAndCap.y) / width;
    let gap = select(-sign(edge) * (abs(edge) - 1.0), 0.0, ring);
    let outer = abs(gap) + 1.0;
    // A cap ring has the outer radius 1, and the ring of a join is two half widths wide.
    lineOffset_radius = select(outer, abs(edge), ring);
    let q0 = ((geometry.position.xyz-start)*local).xy / width - (center + select(gap,0.0,first))*lineOffset_corner(a,dir);
    let q1 = ((geometry.position.xyz-end)*local).xy / width - (center + select(gap,0.0,last))*lineOffset_corner(dir,b);
    lineOffset_delta = vec4<f32>(q0, q1);
    let round0 = select(path.jointType, path.capType, first) > 0.5 && (!ring || first);
    let round1 = select(path.jointType, path.capType, last) > 0.5 && (!ring || last);
    lineOffset_limits = vec4<f32>(
      select(-1.0, dot(q0, -dir), round0), select(-1.0, dot(q1, dir), round1),
      lineOffset_cut(a, dir, q0 / outer, first), lineOffset_cut(dir, b, q1 / outer, last)
    );
    // PathLayer uses y outside the segment to clip the unshifted join. Dashes have a separate coordinate.
    if (!first) { (*pathPosition).y = max((*pathPosition).y, 0.0); }
    if (!last) { (*pathPosition).y = min((*pathPosition).y, *pathLength); }
  }
}
`,
    'wgsl:fs:#decl': 'var<private> lineOffset_coverage: f32;',
    'wgsl:fs:#main-start': /* wgsl */ `
{
  let r = vec2<f32>(length(lineOffset_delta.xy), length(lineOffset_delta.zw));
  // Differentiate the vector before measuring its radius, including at the center.
  let normal = lineOffset_delta / max(r.xxyy, vec4<f32>(1e-6));
  let dx = dpdx(lineOffset_delta);
  let dy = dpdy(lineOffset_delta);
  let gradient = max(vec2<f32>(
    length(vec2<f32>(dot(dx.xy, normal.xy), dot(dy.xy, normal.xy))),
    length(vec2<f32>(dot(dx.zw, normal.zw), dot(dy.zw, normal.zw)))
  ), vec2<f32>(1e-6));
  let radius = lineBlur_values.w;
  let radii = select(vec2<f32>(radius, max(radius - 2.0, 0.0)), vec2<f32>(1.0, radius), lineOffset.capRing > 0.5);
  let beyond = lineOffset_limits.xy > vec2<f32>(0.0);
  let bevel = lineOffset_limits.zw;
  let chord = clamp(vec2<f32>(0.5) - bevel / max(fwidth(bevel), vec2<f32>(1e-6)), vec2<f32>(0.0), vec2<f32>(1.0));
  // Without a hole there is no inner edge, and the center is inside.
  let distance = select(radii.x - r, min(radii.x - r, r - radii.y), radii.y > 0.0);
  let fade = clamp(distance / gradient + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
  let coverage = select(chord, fade, beyond);
  lineOffset_coverage = min(coverage.x, coverage.y);
  if (lineOffset.capRing > 0.5) {
    let ringRadius = select(r.y, r.x, beyond.x);
    let slope = select(gradient.y, gradient.x, beyond.x);
    let blur = lineBlur_values.x;
    let hole = clamp(((ringRadius - radii.y) / slope + blur + 0.5) / (blur + 1.0), 0.0, 1.0);
    let outside = clamp(((radii.x - ringRadius) / slope + 0.5) / (blur + 1.0), 0.0, 1.0);
    lineOffset_coverage = select(0.0, min(hole / max(outside, 1e-6), 1.0), any(beyond));
  }
}
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
if (lineOffset_coverage <= 0.0) { discard; }
if (picking.isActive <= 0.5) { (*color).a *= lineOffset_coverage; }
`
  }
};
