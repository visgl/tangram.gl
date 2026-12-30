// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project32} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {fillTranslateModule, hasSymbolTranslate} from './fill-style-extensions';
import {GLOBE_RADIUS, globeHorizonModuleGLSL, globeHorizonModuleWGSL} from './globe-horizon-module';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {VERTEX_STAGE} from './shader-stages';

/** A symbol's `*-rotation-alignment` and `*-pitch-alignment`, with `auto` resolved. */
export type SymbolAlignment = {rotation: 'map' | 'viewport'; pitch: 'map' | 'viewport'};

/**
 * The place on the screen, from the anchor of a symbol, of the pixel `x` to the right and `y` down
 * in the symbol.
 */
export type SymbolProjection = (x: number, y: number) => [number, number];

const uniformTypes = {right: 'vec2<f32>', isFlat: 'f32'} as const;

/**
 * The common-space position on a globe of the anchor of a symbol, in GLSL and in WGSL.
 * `isTranslated`: whether the layer has a `SymbolTranslateExtension` that moves the anchor (see
 * `hasSymbolTranslate`). It moves the anchor on a plane. This position has the height before the move.
 */
const getGlobeAnchorSource = (isTranslated: boolean): string =>
  isTranslated
    ? 'normalize(fillTranslate_getPosition(geometry.position).xyz) * length(geometry.position.xyz)'
    : 'geometry.position.xyz';

const getAlignmentGLSL = (isTranslated: boolean) => createShaderInjectionPlugin({
  name: 'symbolAlignment',
  dependencies: [
    project32,
    globeHorizonModuleGLSL,
    ...(isTranslated ? [fillTranslateModule.module!] : [])
  ],
  vs: /* glsl */ `
layout(std140) uniform symbolAlignmentUniforms {
  vec2 right;
  float isFlat;
} symbolAlignment;

// Moves the vertex from the anchor, which is in gl_Position, or turns its offset in pixels.
void symbolAlignment_align(inout vec3 size) {
  // The east, the north and the up on the ground.
  mat3 axes = mat3(1.0);
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    vec3 globePosition = ${getGlobeAnchorSource(isTranslated)};
    // At a height above the ground, the map is larger.
    axes = project_get_orientation_matrix(globePosition) * (length(globePosition) / GLOBE_RADIUS);
    if (symbolAlignment.isFlat > 0.5 && globeHorizon_isPastPlane(globePosition)) {
      gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
      size.xy = vec2(0.0);
      return;
    }
  }
  vec4 anchor = gl_Position;
  if (symbolAlignment.isFlat > 0.5) {
    vec2 right = symbolAlignment.right;
    vec2 offset = (right * size.x + vec2(-right.y, right.x) * size.y) / project.scale;
    gl_Position += project.viewProjectionMatrix * vec4(axes * vec3(offset, 0.0), 0.0);
    // All of the symbol has the depth of its anchor, as a billboard has.
    gl_Position.z = anchor.z / anchor.w * gl_Position.w;
    size.xy = vec2(0.0);
    return;
  }
  vec4 clip = project.viewProjectionMatrix * vec4(axes[0], 0.0);
  vec2 direction = normalize((clip.xy * anchor.w - anchor.xy * clip.w) * project.viewportSize);
  size.xy = direction * size.x + vec2(-direction.y, direction.x) * size.y;
}
`,
  uniformTypes,
  inject: {
    // The position hook ran before: `*-translate` and a terrain have moved the anchor.
    'vs:DECKGL_FILTER_SIZE': 'symbolAlignment_align(size);'
  }
});

/** The WGSL of `getAlignmentGLSL`. The module of `SymbolTranslateExtension` moves the anchor. */
const getAlignmentWGSL = (isTranslated: boolean): ShaderPlugin => ({
  name: 'symbolAlignment',
  module: {
    name: 'symbolAlignment',
    bindingLayout: [{name: 'symbolAlignment', group: 1, visibility: VERTEX_STAGE}],
    dependencies: [globeHorizonModuleWGSL],
    source: /* wgsl */ `
struct SymbolAlignmentUniforms {
  right: vec2<f32>,
  isFlat: f32,
};
@group(1) @binding(auto) var<uniform> symbolAlignment: SymbolAlignmentUniforms;
var<private> symbolAlignment_size: vec2<f32>;
`,
    uniformTypes
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the size that a `SymbolPerspectiveExtension` gives.
      order: 2,
      wgsl: /* wgsl */ `
  // The position hook runs later, and draws the vertex around the anchor.
  symbolAlignment_size = (*size).xy;
  *size = vec3<f32>(0.0, 0.0, (*size).z);
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After `*-translate` and a terrain have moved the anchor.
      order: 1,
      wgsl: /* wgsl */ `
  if ((*position).w > 0.0) {
    let pixels = symbolAlignment_size;
    let anchor = *position;
    let isFlat = symbolAlignment.isFlat > 0.5;
    var isHidden = false;
    // The east, the north and the up on the ground.
    var axes = mat3x3<f32>(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0);
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      let globePosition = ${getGlobeAnchorSource(isTranslated)};
      // At a height above the ground, the map is larger.
      axes = project_get_orientation_matrix(globePosition) * (length(globePosition) / GLOBE_RADIUS);
      isHidden = isFlat && globeHorizon_isPastPlane(globePosition);
    }
    if (isHidden) {
      *position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    } else if (isFlat) {
      let right = symbolAlignment.right;
      let offset = (right * pixels.x + vec2<f32>(-right.y, right.x) * pixels.y) / project.scale;
      let clip =
        anchor + project.viewProjectionMatrix * vec4<f32>(axes * vec3<f32>(offset, 0.0), 0.0);
      // All of the symbol has the depth of its anchor, as a billboard has.
      *position = vec4<f32>(clip.xy, anchor.z / anchor.w * clip.w, clip.w);
    } else {
      let clip = project.viewProjectionMatrix * vec4<f32>(axes[0], 0.0);
      let direction = normalize((clip.xy * anchor.w - anchor.xy * clip.w) * project.viewportSize);
      let aligned = direction * pixels.x + vec2<f32>(-direction.y, direction.x) * pixels.y;
      *position = vec4<f32>(anchor.xy + project_pixel_size_to_clipspace(aligned), anchor.zw);
    }
  }
`
    }
  ]
});

/**
 * Aligns billboards at points as `*-rotation-alignment` and `*-pitch-alignment` ask, on a map and
 * on a globe, at every frame without updating any attribute. With `map` pitch alignment they lie
 * on the ground, turned with the map or, for `viewport` rotation alignment, by the bearing against
 * it. With `viewport` pitch alignment they face the viewer, turned to the map's east on the screen.
 * The shaders use the anchor where `*-translate` and a terrain have moved it. As in MapLibre GL JS, a
 * flat symbol does not show past the plane through the horizon of a globe, also at a height.
 */
export class SymbolAlignmentExtension extends LayerExtension<SymbolAlignment> {
  static extensionName = 'SymbolAlignmentExtension';

  constructor(opts: SymbolAlignment) {
    super(opts);
  }

  getShaders(this: Layer) {
    const getPlugin = this.context.device.type === 'webgpu' ? getAlignmentWGSL : getAlignmentGLSL;
    return {plugins: [getPlugin(hasSymbolTranslate(this))]};
  }

  draw(this: Layer, _: unknown, extension: SymbolAlignmentExtension) {
    // Composite layers pass the extension on and have no model.
    if (this.isComposite) {
      return;
    }
    this.setShaderModuleProps({
      symbolAlignment: {
        right: getAlignedRight(extension.opts, this.context.viewport),
        isFlat: extension.opts.pitch === 'map' ? 1 : 0
      }
    });
  }
}

/** Whether a `SymbolAlignmentExtension` draws the symbols of a layer flat on the ground. */
export function hasFlatAlignment(layer: Layer): boolean {
  return layer.props.extensions.some(
    extension => extension instanceof SymbolAlignmentExtension && extension.opts.pitch === 'map'
  );
}

/** The direction to a symbol's right on the ground, along the east and the north. */
function getAlignedRight({rotation}: SymbolAlignment, viewport: any): [number, number] {
  const bearing = rotation === 'map' ? 0 : ((viewport.bearing || 0) * Math.PI) / 180;
  return [Math.cos(bearing), -Math.sin(bearing)];
}

type GroundAxes = {east: number[]; north: number[]};
const MAP_AXES: GroundAxes = {east: [1, 0, 0], north: [0, 1, 0]};

/**
 * The east and the north on the ground at the common-space point `common`, as long as a common unit
 * of the map at the height of `origin`: at a height above the ground of a globe, the map is larger.
 */
function getGroundAxes(common: number[], origin: number[], isGlobe: boolean): GroundAxes {
  if (!isGlobe) {
    return MAP_AXES;
  }
  // The globe is centred at the origin with its axis along z.
  const [cx, cy, cz = 0] = common;
  const length = Math.hypot(cx, cy, cz) || 1;
  const up = [cx / length, cy / length, cz / length];
  const eastLength = Math.hypot(up[0], up[1]);
  const size = Math.hypot(...origin) / GLOBE_RADIUS;
  const east =
    eastLength > 0 ? [(-up[1] / eastLength) * size, (up[0] / eastLength) * size, 0] : [size, 0, 0];
  const north = [
    up[1] * east[2] - up[2] * east[1],
    up[2] * east[0] - up[0] * east[2],
    up[0] * east[1] - up[1] * east[0]
  ];
  return {east, north};
}

/**
 * A corner of a symbol at or behind the camera plane has no place on the screen.
 * `getAlignedProjection` takes the point on its line to the anchor at this share of the anchor's
 * depth.
 */
const MIN_CORNER_DEPTH = 0.05;

/**
 * How `SymbolAlignmentExtension` draws a symbol whose anchor is at the common-space point `anchor`,
 * where `*-translate` has moved it from `origin`.
 */
export function getAlignedProjection(
  viewport: any,
  anchor: number[],
  alignment: SymbolAlignment,
  isGlobe: boolean,
  origin: number[] = anchor
): SymbolProjection {
  const {east, north} = getGroundAxes(anchor, origin, isGlobe);
  const m = viewport.pixelProjectionMatrix as number[];
  const step = 1 / (viewport.scale || 1);
  const [cx, cy, cz = 0] = anchor;
  // The anchor on the screen, in homogeneous coordinates.
  const x0 = m[0] * cx + m[4] * cy + m[8] * cz + m[12];
  const y0 = m[1] * cx + m[5] * cy + m[9] * cz + m[13];
  const w0 = m[3] * cx + m[7] * cy + m[11] * cz + m[15];
  /** How they change for a move on the ground of `x` pixels to the east and `y` to the north. */
  const getChange = (x: number, y: number): number[] => {
    const dx = (east[0] * x + north[0] * y) * step;
    const dy = (east[1] * x + north[1] * y) * step;
    const dz = (east[2] * x + north[2] * y) * step;
    return [
      m[0] * dx + m[4] * dy + m[8] * dz,
      m[1] * dx + m[5] * dy + m[9] * dz,
      m[3] * dx + m[7] * dy + m[11] * dz
    ];
  };
  const right = getAlignedRight(alignment, viewport);
  const [rx, ry, rw] = getChange(right[0], right[1]);
  if (alignment.pitch === 'viewport') {
    const [ax, ay] = [rx * w0 - x0 * rw, ry * w0 - y0 * rw];
    const length = Math.hypot(ax, ay) || 1;
    const [cos, sin] = [ax / length, ay / length];
    return (x, y) => [cos * x - sin * y, sin * x + cos * y];
  }
  // Down is the right, turned by a quarter clockwise.
  const [bx, by, bw] = getChange(right[1], -right[0]);
  const minimum = MIN_CORNER_DEPTH * w0;
  return (x, y) => {
    const dw = x * rw + y * bw;
    const t = w0 > 0 && w0 + dw < minimum ? (w0 - minimum) / -dw : 1;
    const w = w0 + dw * t;
    return [
      (x0 + (x * rx + y * bx) * t) / w - x0 / w0,
      (y0 + (x * ry + y * by) * t) / w - y0 / w0
    ];
  };
}
