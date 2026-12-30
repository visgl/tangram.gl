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

/** How far a fragment is past the cut of a bevel or a flip bevel (see `JOINT_CUT`). */
const JOINT_CUT_WGSL = /* wgsl */ `
fn lineShape_cut(a: vec2<f32>, b: vec2<f32>, delta: vec2<f32>, cap: bool) -> f32 {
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
}
`;

/**
 * Projects the first `count` of these points: segment start, segment end, and the points before and
 * after the segment.
 *
 * A GPU compiler inlines each projection call, and each copy makes the first visit slower: on Metal
 * a street line pipeline needs 1.4 s with ten copies. A loop needs one copy, but the compiler
 * unrolls a loop with a constant limit. The joint type is 0 or 1, but the compiler cannot know this.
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
struct LineShapeUniforms { squareCap: f32 };
@group(0) @binding(auto) var<uniform> lineShape: LineShapeUniforms;

${JOINT_CUT_WGSL}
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
        'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES':
          'lineBlur_blur = instanceLineBlur * project.devicePixelRatio;'
      }),
      'wgsl:fs:#decl': 'var<private> lineBlur_edge: f32;' +
        (perFeature ? '' : ' var<private> lineBlur_blur: f32;'),
      // Evaluate derivatives before PathLayer discards fragments outside the stroke.
      'wgsl:fs:#main-start': (perFeature ? '' : /* wgsl */ `
lineBlur_blur = lineBlur.blur * project.devicePixelRatio;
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
  if (pathCoverage > 0.0 && picking.isActive <= 0.5) {
    let fade = clamp((lineBlur_edge + 0.5) / (lineBlur_blur + 1.0), 0.0, 1.0);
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
    // Reuse the variables of PathStyle: the row of the dash table needs no other one.
    'wgsl:vs:DECKGL_PATH_STYLE_COORDINATES': /* wgsl */ `
#ifdef DASH_MODE_PATH
  if (instanceDashArrays.y < 0.0) {
    pathStyle_dashArray.y = instanceDashArrays.y;
    pathStyle_dashOffset = pathStyle_mod(offsetAndLength.x, max(pathStyle_dashArray.x, 0.0001));
  }
#endif
`,
    // The coverage of the dashes, the part of a period that they cover, and the weight of that part:
    // it replaces the coverage where a period is smaller than a pixel.
    'wgsl:fs:#decl':
      'var<private> lineDash_coverage: f32; var<private> lineDash_duty: f32;' +
      ' var<private> lineDash_dutyWeight: f32;',
    'wgsl:fs:#main-start': /* wgsl */ `
#ifdef DASH_MODE_PATH
{
  lineDash_coverage = 1.0;
  lineDash_duty = 1.0;
  lineDash_dutyWeight = 0.0;
  let row = i32(-pathStyle_dashArray.y - 1.0);
  let period = pathStyle_dashArray.x;
  let along = clamp(varyings.vDashSegment.x, 0.0, varyings.vDashSegment.y) + pathStyle_dashOffset;
  let filterWidth = max(fwidth(along), 0.0001);
#ifdef LINE_OFFSET_ENABLED
  let x = lineOffset_across;
  let gap = lineOffset_gapAndBlur.x;
  let capScale = select(1.0, 2.0 / (1.0 - gap), gap > 0.0);
#else
  let x = varyings.vPathPosition.x;
  let capScale = 1.0;
#endif
  let rounded = path.capType > 0.5;
  var nearest = period;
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
    let span = 2.0 * sqrt(max(1.0 - x * x, 0.0)) / capScale;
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
      lineDash_duty = clamp((header.z * scale + caps + min(max(period - previous, 0.0), span)) / period, 0.0, 1.0);
    } else {
      lineDash_coverage = select(clamp(covered / filterWidth, 0.0, 1.0), select(0.0, 1.0, inDash), picking.isActive > 0.5);
    }
  }
  let radius = length(vec2<f32>(nearest * capScale, x));
  // The GLSL dash cap reaches the padded stroke edge. WebGPU pads the vertices
  // without changing the coordinates, so add that half pixel to the radius here.
  var reach = 1.0;
#ifndef PATH_STYLE_OFFSET
  reach += 0.5 * length(vec2<f32>(dpdx(x), dpdy(x)));
#endif
  let edge = (reach - radius) / max(fwidth(radius), 1e-6);
  if (row >= 0 && period > 0.0 && rounded) {
    let fade = select(1.0, smoothedge(0.0, edge), nearest > 0.0);
    let isPicking = picking.isActive > 0.5;
    lineDash_coverage = select(fade, select(0.0, 1.0, radius <= 1.0), isPicking);
    lineDash_dutyWeight = select(smoothstep(period, 2.0 * period, filterWidth), 0.0, isPicking);
  }
}
#endif
`,
    'wgsl:fs:DECKGL_PATH_STYLE_COLOR': /* wgsl */ `
#ifdef DASH_MODE_PATH
{
  var stroke = pathCoverage;
#ifdef LINE_OFFSET_ENABLED
  stroke = lineOffset_fade;
#endif
  var coverage = lineDash_coverage;
  if (path.capType > 0.5 && stroke > 0.0) {
    // The cap and the stroke have one silhouette. The duty is a part of the stroke.
    coverage = mix(min(coverage / stroke, 1.0), lineDash_duty, lineDash_dutyWeight);
  }
  if (coverage <= 0.0) { discard; }
  (*color).a *= coverage;
}
#endif
`
  }
});
