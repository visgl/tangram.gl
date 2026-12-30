// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {ShaderPlugin} from '@luma.gl/shaders';

/**
 * The fade of MapLibre in pixels of the screen, from which on it changes to one pixel. Up to a pitch of
 * 60 degrees, the default limit of MapLibre, it is longer only at the lower corners of a wide view.
 */
const LONG_FADE = 1.6;
const POSITION_ORDER = 50;

const GLSL = /* glsl */ `
// The blur of the line in pixels. An extension sets it in the hook DECKGL_FILTER_SIZE.
float lineFade_blur;
`;

const GLSL_FRAGMENT = /* glsl */ `
/**
 * How many lengths of the fade are in half the width of the stroke. The other two arguments are screen
 * gradients: of the position across the line, in half widths, and of the position along the line.
 */
float lineFade_getScale(vec3 position, vec2 across, vec2 along) {
  // Straight across the line on the ground: the position along it does not change.
  vec2 direction = vec2(along.y, -along.x);
  vec3 change = dFdx(position) * direction.x + dFdy(position) * direction.y;
  // MapLibre leaves out the change of the depth. The size on the screen has it.
  float size = length(change.xy);
  float screenSize = length(change.xy - position.xy / position.z * change.z);
  size = mix(size, screenSize, smoothstep(${LONG_FADE}, ${2 * LONG_FADE}, screenSize / max(size, 1e-12)));
  return size * gl_FragCoord.w / max(abs(dot(across, direction)), 1e-12);
}
`;

const WGSL = /* wgsl */ `
fn lineFade_getScale(depth: f32, across: vec2<f32>, along: vec2<f32>) -> f32 {
  let position = lineFade_position;
  let direction = vec2<f32>(along.y, -along.x);
  let change = dpdx(position) * direction.x + dpdy(position) * direction.y;
  let size = length(change.xy);
  let screenSize = length(change.xy - position.xy / position.z * change.z);
  let part = smoothstep(${LONG_FADE}, ${2 * LONG_FADE}, screenSize / max(size, 1e-12));
  return mix(size, screenSize, part) * depth / max(abs(dot(across, direction)), 1e-12);
}
`;

/**
 * The fade at the edges of a line, as in MapLibre GL JS (`v_gamma_scale` in
 * `src/shaders/glsl/line.vertex.glsl`).
 *
 * MapLibre draws a stroke half a device pixel wider at each edge, on the ground. The line fades from
 * this edge inwards, over `line-blur` and one device pixel of the screen. MapLibre gets the length of
 * this fade on the ground from the clip positions of the center and of the edge of the stroke. It
 * divides both by the depth of the edge. So in a tilted view, the fade of a distant line is shorter
 * than a pixel of the screen, and the line does not become too faint. The fade of a line near the
 * camera is longer. It has no limit where the camera looks along the ground, as in a
 * `FirstPersonView`: there, the fade is one pixel of the screen (see `LONG_FADE`).
 *
 * `lineFade_position` is the clip position (x, y and w), in lengths of the fade. It is linear on the ground, and
 * the fragment shader finds how much it changes across the line. The vertex shader could find this
 * too, but in WGSL a plugin must project the ends of the segment again for it. The pipeline of a line
 * then takes more than two times as long to compile.
 */
export const lineFadePlugin: ShaderPlugin = {
  name: 'lineFade',
  module: {name: 'lineFade', vs: GLSL, fs: GLSL_FRAGMENT, source: WGSL},
  interStageVariables: {lineFade_position: {type: 'vec3<f32>'}},
  injections: [
    {stage: 'vertex', target: '#decl', wgsl: 'var<private> lineFade_blur: f32;'},
    // After `LineShapeExtension` moves the caps and joins.
    {
      stage: 'vertex',
      target: '#main-end',
      order: POSITION_ORDER,
      glsl: `
  lineFade_position = gl_Position.xyw * vec3(0.5 * project.viewportSize, 1.0) /
    (lineFade_blur * project.devicePixelRatio + 1.0);
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: POSITION_ORDER,
      wgsl: `
  lineFade_position = (*position).xyw * vec3<f32>(0.5 * project.viewportSize, 1.0) /
    (lineFade_blur * project.devicePixelRatio + 1.0);
`
    }
  ]
};
