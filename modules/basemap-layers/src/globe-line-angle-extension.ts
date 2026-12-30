// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project32} from '@deck.gl/core';
import type {FirstPersonViewport, Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {isGeographicFirstPersonViewport} from './projected-background-layer';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

/**
 * Turns a billboard drawn along a line on a globe from the line's direction at the anchor (the
 * instance angle, counter-clockwise from east) to that direction as the view draws it, so the label
 * follows its line on every frame, at any bearing, anywhere on the globe, without updating any
 * attribute. The direction on screen is the line's tangent at the anchor, east and north on the
 * globe's surface (the derivatives of `project_globe_`), through the view-projection matrix: exact,
 * with no difference of nearby positions to lose precision.
 *
 * With `SymbolTranslateExtension`, which defines `SYMBOL_TRANSLATE`, the tangent turns with the ground
 * of a globe to the translated anchor, as in MapLibre GL JS.
 *
 * With `keepUpright`, a billboard that would read upside down there is turned by another half turn,
 * as `getUprightAngle` turns it from the bearing alone: away from the middle of the view the bearing
 * does not tell which way the view draws a line.
 *
 * With `pixelOffset`, the name of the layer's pixel offset attribute, that offset is not turned
 * around with the billboard: it is a direction along and across the line (see
 * `withLineDirection`), and stays on the same side of the line.
 *
 * The instance angle and pixel offset are only declared in the layer's own shader source, after the
 * hook functions, so they are copied into globals at the start of `main`.
 */
const getGlobeLineAngleModule = (keepUpright: boolean, pixelOffset?: string, mercator = false) => createShaderInjectionPlugin({
  name: `${mercator ? 'mercator' : 'globe'}LineAngle${keepUpright ? 'Upright' : ''}${pixelOffset ? `_${pixelOffset}` : ''}`,
  dependencies: [project32],
  inject: {
    'vs:#decl': /* glsl */ `
float globeLineAngle_angle;
vec2 globeLineAngle_pixelOffset;
`,
    'vs:#main-start': /* glsl */ `
  globeLineAngle_angle = radians(instanceAngles);
  // As the layer adds it to the billboard's offset, y down.
  globeLineAngle_pixelOffset = ${pixelOffset ? `vec2(${pixelOffset}.x, -${pixelOffset}.y)` : 'vec2(0.0)'};
`,
    'vs:DECKGL_FILTER_SIZE': /* glsl */ `
  if (${mercator ? 'true' : 'project.projectionMode == PROJECTION_MODE_GLOBE'}) {
    ${mercator ? `
    vec3 globeLineAngle_tangent = vec3(cos(globeLineAngle_angle), sin(globeLineAngle_angle), 0.0);
    vec4 globeLineAngle_clip = project_common_position_to_clipspace(geometry.position);
    ` : `
    float globeLineAngle_lambda = radians(geometry.worldPosition.x);
    float globeLineAngle_phi = radians(geometry.worldPosition.y);
    vec3 globeLineAngle_east = vec3(cos(globeLineAngle_lambda), sin(globeLineAngle_lambda), 0.0);
    vec3 globeLineAngle_north = vec3(
      -sin(globeLineAngle_lambda) * sin(globeLineAngle_phi),
      cos(globeLineAngle_lambda) * sin(globeLineAngle_phi),
      cos(globeLineAngle_phi)
    );
    vec3 globeLineAngle_tangent = cos(globeLineAngle_angle) * globeLineAngle_east +
      sin(globeLineAngle_angle) * globeLineAngle_north;
    vec3 globeLineAngle_anchor = project_position(geometry.worldPosition);
#ifdef SYMBOL_TRANSLATE
    vec3 globeLineAngle_moved = fillTranslate_getPosition(vec4(globeLineAngle_anchor, 1.0)).xyz;
    globeLineAngle_tangent =
      fillTranslate_turn(globeLineAngle_tangent, globeLineAngle_anchor, globeLineAngle_moved);
    globeLineAngle_anchor = globeLineAngle_moved;
#endif
    vec4 globeLineAngle_clip = project_common_position_to_clipspace(vec4(globeLineAngle_anchor, 1.0));
    `}
    vec4 globeLineAngle_clipTangent = project.viewProjectionMatrix * vec4(globeLineAngle_tangent, 0.0);
    // The derivative of the anchor's normalized device coordinates, times w squared, in pixels.
    vec2 globeLineAngle_screen = (globeLineAngle_clipTangent.xy * globeLineAngle_clip.w -
      globeLineAngle_clip.xy * globeLineAngle_clipTangent.w) * project.viewportSize;
    float globeLineAngle_turn =
      atan(globeLineAngle_screen.y, globeLineAngle_screen.x) - globeLineAngle_angle;
    float globeLineAngle_cos = cos(globeLineAngle_turn);
    float globeLineAngle_sin = sin(globeLineAngle_turn);
    mat2 globeLineAngle_rotation =
      mat2(globeLineAngle_cos, globeLineAngle_sin, -globeLineAngle_sin, globeLineAngle_cos);
${
  keepUpright
    ? `    if (globeLineAngle_screen.x < 0.0) {
      // Turned around, but for the pixel offset: -(size - offset) + offset.
      size.xy = 2.0 * globeLineAngle_pixelOffset - size.xy;
    }
`
    : ''
}    size.xy = globeLineAngle_rotation * size.xy;
  }
`
  }
});

const GLOBE_LINE_ANGLE_MODULES = {
  free: getGlobeLineAngleModule(false),
  upright: getGlobeLineAngleModule(true),
  // The pixel offset attributes of `IconLayer` (and the glyphs of `TextLayer`) and of
  // `TextLayer`'s backgrounds.
  instancePixelOffset: getGlobeLineAngleModule(true, 'instancePixelOffset'),
  instancePixelOffsets: getGlobeLineAngleModule(true, 'instancePixelOffsets')
};

/** Project the line tangent onto the screen before turning a billboard. */
function getLineAnglePluginWGSL(pixelOffset: string, keepUpright: boolean, keepOffsetSide = true): ShaderPlugin {
  // Glyphs and text backgrounds both expose these attributes in their vertex entry point.
  const input = pixelOffset === 'instancePixelOffsets' ? 'attributes' : 'inp';
  return {
    name: `lineAngle${keepUpright ? 'Upright' : ''}_${pixelOffset}_${keepOffsetSide}`,
    injections: [
      {stage: 'vertex', target: '#decl', wgsl: `
var<private> lineAngle: f32;
var<private> linePixelOffset: vec2<f32>;
`},
      {stage: 'vertex', target: '#main-start', wgsl: `
lineAngle = radians(${input}.instanceAngles);
${keepUpright && keepOffsetSide ? `linePixelOffset = vec2<f32>(${input}.${pixelOffset}.x, -${input}.${pixelOffset}.y);` : ''}
`},
      {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      wgsl: /* wgsl */ `
  {
    let angle = lineAngle;
    let direction = vec2<f32>(cos(angle), sin(angle));
    var axis = vec3<f32>(direction, 0.0);
    var anchor = geometry.position;
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      let lng = radians(geometry.worldPosition.x);
      let lat = radians(geometry.worldPosition.y);
      let east = vec3<f32>(cos(lng), sin(lng), 0.0);
      let north = vec3<f32>(-sin(lng) * sin(lat), cos(lng) * sin(lat), cos(lat));
      axis = direction.x * east + direction.y * north;
      anchor = vec4<f32>(project_position_vec3_f64(geometry.worldPosition, vec3<f32>(0.0)), 1.0);
#ifdef SYMBOL_TRANSLATE
      let moved = fillTranslate_getPosition(anchor);
      axis = fillTranslate_turn(axis, anchor.xyz, moved.xyz);
      anchor = moved;
#endif
    }
    let clip = project_common_position_to_clipspace(anchor);
    let tangent = project.viewProjectionMatrix * vec4<f32>(axis, 0.0);
    let screen = (tangent.xy * clip.w - clip.xy * tangent.w) * project.viewportSize;
    let turn = atan2(screen.y, screen.x) - angle;
    var offset = (*size).xy;
    ${keepUpright ? `
    if (screen.x < 0.0) {
      offset = 2.0 * linePixelOffset - offset;
    }
    ` : ''}
    let rotation = mat2x2<f32>(cos(turn), sin(turn), -sin(turn), cos(turn));
    *size = vec3<f32>(rotation * offset, (*size).z);
  }
`
      }
    ]
  };
}

const MERCATOR_LINE_ANGLE_MODULES = {
  free: getGlobeLineAngleModule(false, undefined, true),
  instancePixelOffset: getGlobeLineAngleModule(true, 'instancePixelOffset', true),
  instancePixelOffsets: getGlobeLineAngleModule(true, 'instancePixelOffsets', true)
};

const LINE_ANGLE_WGSL = {
  uprightIcon: getLineAnglePluginWGSL('instancePixelOffset', true, false),
  instancePixelOffset: {
    free: getLineAnglePluginWGSL('instancePixelOffset', false),
    upright: getLineAnglePluginWGSL('instancePixelOffset', true)
  },
  instancePixelOffsets: {
    free: getLineAnglePluginWGSL('instancePixelOffsets', false),
    upright: getLineAnglePluginWGSL('instancePixelOffsets', true)
  }
};

/**
 * Turns camera-facing labels along the projected line, upright with `keepUpright`. The globe
 * and viewport-pitched road text use this on both backends.
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers. With `keepOffsetSide`, text kept upright is turned around without its pixel offset,
 * which must then be a direction along and across the line, as `text-offset` is.
 */
export class GlobeLineAngleExtension extends LayerExtension<{
  keepUpright: boolean;
  keepOffsetSide?: boolean;
  mercator?: boolean;
}> {
  static extensionName = 'GlobeLineAngleExtension';

  constructor(opts: {keepUpright: boolean; keepOffsetSide?: boolean; mercator?: boolean}) {
    super(opts);
  }

  getShaders(this: Layer, extension: GlobeLineAngleExtension) {
    const {keepUpright, keepOffsetSide, mercator} = extension.opts;
    // `TextLayer`'s backgrounds name the attribute in the plural.
    const attributes = (this.getAttributeManager() as any)?.attributes || {};
    const pixelOffset = attributes.instancePixelOffsets ? 'instancePixelOffsets' : 'instancePixelOffset';
    if (this.context.device.type === 'webgpu') {
      const plugin = !mercator && keepUpright && !keepOffsetSide
        ? LINE_ANGLE_WGSL.uprightIcon
        : LINE_ANGLE_WGSL[pixelOffset][keepUpright ? 'upright' : 'free'];
      return {plugins: [plugin]};
    }
    if (mercator) {
      return {plugins: [MERCATOR_LINE_ANGLE_MODULES[keepUpright ? pixelOffset : 'free']]};
    }
    if (!keepUpright) {
      return {plugins: [GLOBE_LINE_ANGLE_MODULES.free]};
    }
    if (!keepOffsetSide) {
      return {plugins: [GLOBE_LINE_ANGLE_MODULES.upright]};
    }
    return {plugins: [GLOBE_LINE_ANGLE_MODULES[pixelOffset]]};
  }
}

/** Forward distance to the ground at the view center, limited to the far plane at the horizon. */
export function getFirstPersonLabelReferenceDepth(viewport: FirstPersonViewport): number {
  const {cameraPosition, viewMatrixInverse, projectionMatrix} = viewport;
  const groundDepth = cameraPosition[2] / viewMatrixInverse[10];
  const farDepth = projectionMatrix[14] / (projectionMatrix[10] + 1);
  const hasFarDepth = Number.isFinite(farDepth) && farDepth > 0;
  if (Number.isFinite(groundDepth) && groundDepth > 0) {
    return hasFarDepth ? Math.min(groundDepth, farDepth) : groundDepth;
  }
  return hasFarDepth ? farDepth : 0;
}

/** MapLibre's viewport-pitched symbol size, shared with placement. */
export function getFirstPersonLabelPerspective(referenceDepth: number, anchorDepth: number): number {
  return referenceDepth > 0 && anchorDepth > 0
    ? Math.min(4, 0.5 + 0.5 * referenceDepth / anchorDepth)
    : 1;
}

const firstPersonLabelSizeUniforms = {referenceDepth: 'f32'} as const;

const firstPersonLabelSizeGLSL = createShaderInjectionPlugin({
  name: 'firstPersonLabelSize',
  dependencies: [project32],
  vs: /* glsl */ `
layout(std140) uniform firstPersonLabelSizeUniforms {
  float referenceDepth;
} firstPersonLabelSize;
`,
  uniformTypes: firstPersonLabelSizeUniforms,
  inject: {
    'vs:DECKGL_FILTER_SIZE': {
      order: 1,
      injection: `
  float referenceDepth = firstPersonLabelSize.referenceDepth;
  if (referenceDepth > 0.0) {
    float anchorDepth = project_common_position_to_clipspace(geometry.position).w;
    float perspective = anchorDepth > 0.0 ? min(4.0, 0.5 + 0.5 * referenceDepth / anchorDepth) : 1.0;
    size.xy *= perspective * max(0.0, anchorDepth) / project.focalDistance;
  }
`
    }
  }
});

const firstPersonLabelSizeWGSL: ShaderPlugin = {
  name: 'firstPersonLabelSize',
  module: {
    name: 'firstPersonLabelSize',
    source: /* wgsl */ `
struct FirstPersonLabelSizeUniforms {
  referenceDepth: f32,
};
@group(1) @binding(auto) var<uniform> firstPersonLabelSize: FirstPersonLabelSizeUniforms;
`,
    uniformTypes: firstPersonLabelSizeUniforms
  },
  injections: [{
    stage: 'vertex',
    target: 'DECKGL_FILTER_SIZE',
    order: 1,
    wgsl: `
  let referenceDepth = firstPersonLabelSize.referenceDepth;
  if (referenceDepth > 0.0) {
    let anchorDepth = project_common_position_to_clipspace(geometry.position).w;
    var perspective = 1.0;
    if (anchorDepth > 0.0) {
      perspective = min(4.0, 0.5 + 0.5 * referenceDepth / anchorDepth);
    }
    let firstPersonLabelScale = perspective * max(0.0, anchorDepth) / project.focalDistance;
    *size = vec3<f32>((*size).xy * firstPersonLabelScale, (*size).z);
  }
`
  }]
};

/** Size first-person billboard symbols in screen pixels with MapLibre's distance falloff. */
export class FirstPersonLabelSizeExtension extends LayerExtension {
  static extensionName = 'FirstPersonLabelSizeExtension';

  getShaders(this: Layer) {
    return {plugins: [this.context.device.type === 'webgpu' ? firstPersonLabelSizeWGSL : firstPersonLabelSizeGLSL]};
  }

  draw(this: Layer) {
    const {viewport} = this.context;
    this.setShaderModuleProps({
      firstPersonLabelSize: {
        referenceDepth: isGeographicFirstPersonViewport(viewport)
          ? getFirstPersonLabelReferenceDepth(viewport)
          : 0
      }
    });
  }
}
