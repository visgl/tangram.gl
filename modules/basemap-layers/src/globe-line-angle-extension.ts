// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project32} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {fillTranslateModule, hasSymbolTranslate} from './fill-style-extensions';
import {createShaderInjectionPlugin, getVertexInputName} from './shader-injection-plugin';

/** The rounding error of `isPointingLeft`, as a part of the length. */
const DIRECTION_TOLERANCE = 0.00001;

/**
 * Whether a direction on the screen points left: a symbol kept upright is then turned around. A
 * line that runs straight up or down does not point left, whichever sign rounding gives its `x`.
 */
export function isPointingLeft(x: number, y: number): boolean {
  return x < -DIRECTION_TOLERANCE * Math.abs(y);
}

/**
 * Turns a billboard drawn along a line on a globe from the line's direction at the anchor (the
 * instance angle, counter-clockwise from east) to that direction as the view draws it, so the label
 * follows its line on every frame, at any bearing, anywhere on the globe, without updating any
 * attribute. The direction on screen is the line's tangent at the anchor, east and north on the
 * globe's surface (the derivatives of `project_globe_`), through the view-projection matrix: exact,
 * with no difference of nearby positions to lose precision.
 *
 * With `keepUpright`, a billboard that would read upside down there is turned by another half turn,
 * as `getUprightAngle` turns it from the bearing alone: away from the middle of the view the bearing
 * does not tell which way the view draws a line.
 *
 * With `pixelOffset`, the name of the layer's pixel offset attribute, that offset is not turned
 * around with the billboard: it is a direction along and across the line (see
 * `withLineDirection`), and stays on the same side of the line.
 *
 * With `isTranslated`, the direction is that at the anchor as `SymbolTranslateExtension` moves it. On a
 * globe, the tangent turns with the ground to that anchor, as in MapLibre GL JS.
 *
 * With `isRotated`, `instanceLineRotations` is the part of the instance angle that turns the symbol
 * against its line. The symbol keeps this turn on the screen.
 *
 * The instance angle and pixel offset are only declared in the layer's own shader source, after the
 * hook functions, so they are copied into globals at the start of `main`.
 */
const getLineAnglePluginGLSL = (
  keepUpright: boolean,
  pixelOffset: string | null,
  mercator: boolean,
  isTranslated: boolean,
  isRotated: boolean
) => createShaderInjectionPlugin({
  name: `${mercator ? 'mercator' : 'globe'}LineAngle${keepUpright ? 'Upright' : ''}${isTranslated ? 'Translated' : ''}${isRotated ? 'Rotated' : ''}${pixelOffset ? `_${pixelOffset}` : ''}`,
  dependencies: isTranslated ? [project32, fillTranslateModule.module!] : [project32],
  inject: {
    'vs:#decl': /* glsl */ `
float globeLineAngle_angle;
vec2 globeLineAngle_pixelOffset;
${isRotated ? 'in float instanceLineRotations;' : ''}
`,
    'vs:#main-start': /* glsl */ `
  globeLineAngle_angle = radians(instanceAngles${isRotated ? ' - instanceLineRotations' : ''});
  // As the layer adds it to the billboard's offset, y down.
  globeLineAngle_pixelOffset = ${pixelOffset ? `vec2(${pixelOffset}.x, -${pixelOffset}.y)` : 'vec2(0.0)'};
`,
    'vs:DECKGL_FILTER_SIZE': /* glsl */ `
  if (${mercator ? 'true' : 'project.projectionMode == PROJECTION_MODE_GLOBE'}) {
    vec3 globeLineAngle_tangent = vec3(cos(globeLineAngle_angle), sin(globeLineAngle_angle), 0.0);
    vec4 globeLineAngle_anchor = geometry.position;
    // A layer that is made for a map can also be drawn in a globe view.
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      float globeLineAngle_lambda = radians(geometry.worldPosition.x);
      float globeLineAngle_phi = radians(geometry.worldPosition.y);
      vec3 globeLineAngle_east = vec3(cos(globeLineAngle_lambda), sin(globeLineAngle_lambda), 0.0);
      vec3 globeLineAngle_north = vec3(
        -sin(globeLineAngle_lambda) * sin(globeLineAngle_phi),
        cos(globeLineAngle_lambda) * sin(globeLineAngle_phi),
        cos(globeLineAngle_phi)
      );
      globeLineAngle_tangent = globeLineAngle_tangent.x * globeLineAngle_east +
        globeLineAngle_tangent.y * globeLineAngle_north;
      globeLineAngle_anchor = vec4(project_position(geometry.worldPosition), 1.0);
    }
    ${isTranslated ? `
    vec4 globeLineAngle_moved = fillTranslate_getPosition(globeLineAngle_anchor);
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      globeLineAngle_tangent = fillTranslate_turn(
        globeLineAngle_tangent, globeLineAngle_anchor.xyz, globeLineAngle_moved.xyz
      );
    }
    globeLineAngle_anchor = globeLineAngle_moved;
    ` : ''}
    vec4 globeLineAngle_clip = project_common_position_to_clipspace(globeLineAngle_anchor);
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
    ? `    // As \`isPointingLeft\`.
    if (globeLineAngle_screen.x < -${DIRECTION_TOLERANCE} * abs(globeLineAngle_screen.y)) {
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

/** The WGSL of `getLineAnglePluginGLSL`. The module of `SymbolTranslateExtension` moves the anchor. */
function getLineAnglePluginWGSL(
  keepUpright: boolean,
  pixelOffset: string,
  keepOffsetSide: boolean,
  isTranslated: boolean,
  isRotated: boolean,
  input: string
): ShaderPlugin {
  return {
    name: `lineAngle${keepUpright ? 'Upright' : ''}${isTranslated ? 'Translated' : ''}${isRotated ? 'Rotated' : ''}_${pixelOffset}_${keepOffsetSide}`,
    ...(isRotated ? {vertexInputs: {instanceLineRotations: 'f32'}} : {}),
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
    let angle = lineAngle${isRotated ? ' - radians(instanceLineRotations)' : ''};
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
    }
    ${isTranslated ? `
    let moved = fillTranslate_getPosition(anchor);
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      axis = fillTranslate_turn(axis, anchor.xyz, moved.xyz);
    }
    anchor = moved;
    ` : ''}
    let clip = project_common_position_to_clipspace(anchor);
    let tangent = project.viewProjectionMatrix * vec4<f32>(axis, 0.0);
    let screen = (tangent.xy * clip.w - clip.xy * tangent.w) * project.viewportSize;
    let turn = atan2(screen.y, screen.x) - angle;
    var offset = (*size).xy;
    ${keepUpright ? `
    if (screen.x < -${DIRECTION_TOLERANCE} * abs(screen.y)) {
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

type GlobeLineAngleOptions = {
  keepUpright: boolean;
  keepOffsetSide?: boolean;
  /** Whether billboards turn on a map too. */
  mercator?: boolean;
  rotated?: boolean;
  /** Whether a text layer turns only its boxes: its characters have their own places on the screen. */
  isBoxOnly?: boolean;
};

/**
 * Turns camera-facing labels along the projected line, upright with `keepUpright`. The globe
 * and viewport-pitched road text use this on both backends.
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers. With `keepOffsetSide`, text kept upright is turned around without its pixel offset,
 * which must then be a direction along and across the line, as `text-offset` is. Icons take no
 * part in this: their offset turns with them.
 *
 * With `rotated`, for icons, the layer's `getLineRotation` gives the angle by which each symbol is
 * turned against its line, in degrees counter-clockwise: the line's direction is projected, and the
 * symbol keeps that turn on the screen, as MapLibre GL JS adds `icon-rotate`.
 */
export class GlobeLineAngleExtension extends LayerExtension<GlobeLineAngleOptions> {
  static extensionName = 'GlobeLineAngleExtension';
  static defaultProps = {getLineRotation: {type: 'accessor', value: 0}};

  constructor(opts: GlobeLineAngleOptions) {
    super(opts);
  }

  initializeState(this: Layer, _: unknown, extension: GlobeLineAngleExtension) {
    if (extension.opts.rotated) {
      this.getAttributeManager()?.addInstanced({
        instanceLineRotations: {size: 1, accessor: 'getLineRotation', defaultValue: 0}
      });
    }
  }

  getShaders(this: Layer, extension: GlobeLineAngleExtension) {
    const {keepUpright, mercator = false, rotated: isRotated = false} = extension.opts;
    const keepOffsetSide = keepUpright && Boolean(extension.opts.keepOffsetSide);
    // `TextLayer`'s backgrounds name the attribute in the plural.
    const attributes = (this.getAttributeManager() as any)?.attributes || {};
    if (extension.opts.isBoxOnly && attributes.instanceLineGlyphs) {
      return null;
    }
    const pixelOffset = attributes.instancePixelOffsets ? 'instancePixelOffsets' : 'instancePixelOffset';
    const isTranslated = hasSymbolTranslate(this);
    const plugin =
      this.context.device.type === 'webgpu'
        ? getLineAnglePluginWGSL(
            keepUpright,
            pixelOffset,
            keepOffsetSide,
            isTranslated,
            isRotated,
            getVertexInputName(this)
          )
        : getLineAnglePluginGLSL(
            keepUpright,
            keepOffsetSide ? pixelOffset : null,
            mercator,
            isTranslated,
            isRotated
          );
    return {plugins: [plugin]};
  }
}
