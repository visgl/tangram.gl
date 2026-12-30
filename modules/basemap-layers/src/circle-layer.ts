// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension, project} from '@deck.gl/core';
import type {
  Accessor,
  DefaultProps,
  GetPickingInfoParams,
  Layer,
  PickingInfo,
  UpdateParameters,
  Viewport
} from '@deck.gl/core';
import {ClipExtension} from '@deck.gl/extensions';
import {ScatterplotLayer, type ScatterplotLayerProps} from '@deck.gl/layers';
import type {Model} from '@luma.gl/engine';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {recordOwnAttributes, updateExtensionState} from './extension-state';
import {
  FillTranslateExtension,
  getFillTranslateAtZoom,
  type FillTranslateExtensionProps,
  fillTranslateModuleWGSL
} from './fill-style-extensions';
import {createSquareGeometry} from './heatmap-layer';
import {isGlobeViewport} from './is-globe-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {getFeatureSortKey, sortFeaturesByKey} from './sort-key';
import type {FeatureStateLookup} from './feature-state';
import {getVerticesInTile} from './projected-tile-data';
import {MERCATOR_WORLD_SIZE, getStyleZoom, lngLatToMercatorWorld} from './projected-viewport';
import type {TileCover} from './tile-covers';
import {
  type PaintProperty,
  STYLE_ZOOM_STEP,
  type StyleAccessor,
  compileZoomPaintProperty,
  getStyleAccessor,
  getZoomBucket,
  getZoomPaintZoom,
  withOpacity
} from './style-accessor';
import {getStylePropertyDefault, getZoomInterpolationFactor} from './style-expression';
import {hasTerrainExtension} from './terrain-layer';
import type {ResolvedBasemapStyleLayer as BasemapStyleLayer} from './style-resolver';
import {setFeatureOrigin} from './tile-geometry';

const DEFAULT_RADIUS = getStylePropertyDefault('circle-radius') as number;
const DEFAULT_COLOR = getStylePropertyDefault('circle-color') as number[];
const DEFAULT_OPACITY = getStylePropertyDefault('circle-opacity') as number;
const DEFAULT_STROKE_WIDTH = getStylePropertyDefault('circle-stroke-width') as number;
const DEFAULT_STROKE_COLOR = getStylePropertyDefault('circle-stroke-color') as number[];
const DEFAULT_STROKE_OPACITY = getStylePropertyDefault('circle-stroke-opacity') as number;
const DEFAULT_BLUR = getStylePropertyDefault('circle-blur') as number;

/** The inner radius of the circle, in pixels. */
const CIRCLE_RADIUS: PaintProperty<number> = {
  names: ['circle-radius'],
  combine: ([radius]) => Math.max(0, Number(radius ?? DEFAULT_RADIUS))
};

/** The width of the stroke drawn outside the circle. */
const CIRCLE_STROKE_WIDTH: PaintProperty<number> = {
  names: ['circle-stroke-width'],
  combine: ([width]) => Math.max(0, Number(width ?? DEFAULT_STROKE_WIDTH))
};

/** The fill color with its opacity applied. */
const CIRCLE_FILL_COLOR: PaintProperty<number[]> = {
  names: ['circle-color', 'circle-opacity'],
  combine: ([color, opacity]) => withOpacity(color ?? DEFAULT_COLOR, opacity ?? DEFAULT_OPACITY)
};

/** The stroke color with its opacity applied. */
const CIRCLE_STROKE_COLOR: PaintProperty<number[]> = {
  names: ['circle-stroke-color', 'circle-stroke-opacity'],
  combine: ([color, opacity]) =>
    withOpacity(color ?? DEFAULT_STROKE_COLOR, opacity ?? DEFAULT_STROKE_OPACITY)
};

/** Explicit paint accessors and column data bypass the style's circle paint attributes. */
const CIRCLE_PAINT_OVERRIDES = [
  'getRadius', 'getLineWidth', 'getFillColor', 'getLineColor', 'getColor',
  'positions', 'radii', 'lineWidths', 'fillColors', 'lineColors'
];

/** Uniforms of the circle paint at the viewport zoom. */
type CircleZoomPaint = {
  /** Inner radius and stroke width, each negative when it comes from an attribute. */
  size: number[];
  /** RGBA fill, with a negative alpha when it comes from an attribute. */
  fillColor: number[];
  /** RGBA stroke, with a negative alpha when it comes from an attribute. */
  lineColor: number[];
  /** Blend factors for the radius, stroke width, fill and stroke color, in that order. */
  blend: number[];
};

/** Circle paint supplied to the vertex shader. */
type CircleZoomPaintProps = {
  /** The uniform values at the current zoom, or null for ordinary stepped attributes. */
  circleZoomPaint?: ((zoom: number) => CircleZoomPaint) | null;
  /** Inner radius and stroke width at the next style zoom step, and the blur of the circle. */
  getNextCircleSize?: Accessor<any, [number, number, number]>;
  /** Fill RGBA at the next style zoom step. */
  getNextCircleFillColor?: Accessor<any, number[]>;
  /** Stroke RGBA at the next style zoom step. */
  getNextCircleLineColor?: Accessor<any, number[]>;
};

/** Shared layout for the WebGL and WebGPU paint uniforms. */
const circleZoomPaintUniformTypes = {
  size: 'vec2<f32>',
  fillColor: 'vec4<f32>',
  lineColor: 'vec4<f32>',
  blend: 'vec4<f32>'
} as const;

/**
 * Substitutes paint before the vertex shader clamps its radius and stroke width and computes
 * the padded quad and the stroke's inner edge. The size hook receives the vertex offset after
 * those calculations, including any pixel offset.
 */
const circleZoomPaintPlugin = createShaderInjectionPlugin({
  name: 'circleZoomPaint',
  vs: /* glsl */ `
layout(std140) uniform circleZoomPaintUniforms {
  vec2 size;
  vec4 fillColor;
  vec4 lineColor;
  vec4 blend;
} circleZoomPaint;
`,
  uniformTypes: circleZoomPaintUniformTypes,
  inject: {
    'vs:#decl': /* glsl */ `
in vec3 instanceNextCircleSize;
in vec4 instanceNextCircleFillColors;
in vec4 instanceNextCircleLineColors;

vec4 circleZoomPaint_color(vec4 currentColor, vec4 nextColor, vec4 uniformColor, float blend) {
  return uniformColor.a < 0.0 ? mix(currentColor, nextColor, blend) : uniformColor;
}
`,
    'vs:#main-start': /* glsl */ `
  // Locals shadow the input attributes for the rest of main. The size is in pixels.
  vec2 circleZoomPaint_size = mix(
    vec2(instanceRadius, instanceLineWidths), instanceNextCircleSize.xy, circleZoomPaint.blend.xy
  );
  vec4 circleZoomPaint_fill = circleZoomPaint_color(
    instanceFillColors, instanceNextCircleFillColors, circleZoomPaint.fillColor, circleZoomPaint.blend.z
  );
  vec4 circleZoomPaint_line = circleZoomPaint_color(
    instanceLineColors, instanceNextCircleLineColors, circleZoomPaint.lineColor, circleZoomPaint.blend.w
  );
  vec2 resolvedSize = mix(circleZoomPaint_size, circleZoomPaint.size, greaterThanEqual(circleZoomPaint.size, vec2(0.0)));
  float instanceLineWidths = resolvedSize.y;
  float instanceRadius = resolvedSize.x + instanceLineWidths / 2.0;
  vec4 instanceFillColors = circleZoomPaint_fill;
  vec4 instanceLineColors = circleZoomPaint_line;
`,
    'vs:#main-end': /* glsl */ `
  if (outerRadiusPixels <= 0.0) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  }
`
  }
});

/** The same endpoint attributes and draw-time uniforms as the WebGL shader. */
const circleZoomPaintPluginWGSL: ShaderPlugin = {
  name: 'circleZoomPaint',
  module: {
    name: 'circleZoomPaint',
    source: /* wgsl */ `
struct CircleZoomPaintUniforms {
  size: vec2<f32>,
  fillColor: vec4<f32>,
  lineColor: vec4<f32>,
  blend: vec4<f32>
};
@group(0) @binding(auto) var<uniform> circleZoomPaint: CircleZoomPaintUniforms;

fn circleZoomPaint_color(current: vec4<f32>, next: vec4<f32>, constant: vec4<f32>, blend: f32) -> vec4<f32> {
  return select(mix(current, next, blend), constant, constant.a >= 0.0);
}
`,
    uniformTypes: circleZoomPaintUniformTypes
  },
  vertexInputs: {
    instanceNextCircleSize: 'vec3<f32>',
    instanceNextCircleFillColors: 'vec4<f32>',
    instanceNextCircleLineColors: 'vec4<f32>'
  }
};

/**
 * ScatterplotLayer computes the stroke edges before its size hook. Resolve the paint on a
 * local copy of the vertex inputs first. Keep the layer's projection and picking code.
 */
function applyCircleZoomPaint(source: string): string {
  return source.replace('fn vertexMain(attributes: Attributes) -> Varyings {', /* wgsl */ `
fn vertexMain(input: Attributes) -> Varyings {
  var attributes = input;
  let endpoints = mix(vec2<f32>(input.instanceRadius, input.instanceLineWidths),
    instanceNextCircleSize.xy, circleZoomPaint.blend.xy);
  let resolved = select(endpoints, circleZoomPaint.size, circleZoomPaint.size >= vec2<f32>(0.0));
  attributes.instanceRadius = resolved.x + 0.5 * resolved.y;
  attributes.instanceLineWidths = resolved.y;
  attributes.instanceFillColors = circleZoomPaint_color(input.instanceFillColors,
    instanceNextCircleFillColors, circleZoomPaint.fillColor, circleZoomPaint.blend.z);
  attributes.instanceLineColors = circleZoomPaint_color(input.instanceLineColors,
    instanceNextCircleLineColors, circleZoomPaint.lineColor, circleZoomPaint.blend.w);
  if (attributes.instanceRadius <= 0.0) {
    var hidden: Varyings;
    hidden.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
    return hidden;
  }`);
}

/**
 * The upper zoom endpoints read by the circle paint shader, and the blur. They share one buffer: WebGPU
 * guarantees 8 vertex buffers, and the row indexes of the circles and the extensions need theirs. The
 * blur is a part of the size for the same reason: WebGL and WebGPU guarantee 16 vertex attributes, and
 * the circles with two filters of an application (`DataFilterExtension` and `CollisionFilterExtension`)
 * use all of them.
 */
const CIRCLE_ZOOM_BUFFER_GROUP = 'circle-zoom-paint';
const CIRCLE_ZOOM_ATTRIBUTES = {
  instanceNextCircleSize: {
    size: 3,
    accessor: 'getNextCircleSize',
    bufferGroup: CIRCLE_ZOOM_BUFFER_GROUP
  },
  instanceNextCircleFillColors: {
    size: 4,
    type: 'unorm8',
    accessor: 'getNextCircleFillColor',
    bufferGroup: CIRCLE_ZOOM_BUFFER_GROUP
  },
  instanceNextCircleLineColors: {
    size: 4,
    type: 'unorm8',
    accessor: 'getNextCircleLineColor',
    bufferGroup: CIRCLE_ZOOM_BUFFER_GROUP
  }
} as const;

/** `circle-blur`, supplied to the shader only where a style sets it. */
type CircleBlurProps = {
  /** Whether the circles have a blur. */
  hasBlur?: boolean;
  /**
   * The part of the radius, with the stroke, over which a circle fades out. A blur of more than 1
   * makes the center of the circle translucent too.
   */
  getBlur?: Accessor<any, number>;
};

/** The attribute read by the circle blur shader. With a zoom paint, `instanceNextCircleSize` has the blur. */
const CIRCLE_BLUR_ATTRIBUTES = {
  instanceCircleBlur: {size: 1, accessor: 'getBlur'}
} as const;

/**
 * MapLibre GL JS draws no stroke of less than 0.01 pixels. The width of the stroke is a difference of
 * two radii in the fragment shader, so 0.01 itself is a little less there.
 */
const MIN_STROKE_WIDTH = '0.0099';

/**
 * The color of a pixel of a circle, as MapLibre GL JS's `circle.fragment.glsl` calculates it. All
 * distances are parts of the radius with the stroke. The circle fades out inside its edge, over the
 * distance `circleEdge_blur`: one device pixel, or the blur of the circle where that is more. The
 * fill fades into the stroke over the same distance, inside the inner edge of the stroke. The two
 * colors mix premultiplied. ScatterplotLayer fades each edge over one CSS pixel instead, with one
 * half of it outside the edge.
 *
 * The layer's varyings are visible only in the main function. So the color is calculated at the
 * start of the fragment shader, and replaces the color of the layer before all other changes of it. The
 * edge fades after all of them: a highlight of deck.gl (order 99) also colors translucent pixels.
 */
const circleEdgePlugin: ShaderPlugin = {
  name: 'circleEdge',
  module: {
    name: 'circleEdge',
    vs: 'flat out float circleEdge_blur;\n',
    fs: 'flat in float circleEdge_blur;\nvec4 circleEdge_color;\nfloat circleEdge_coverage;\n'
  },
  injections: [
    {
      stage: 'vertex',
      target: '#main-end',
      order: -1,
      glsl: /* glsl */ `
  circleEdge_blur = 1.0 / (project.devicePixelRatio * outerRadiusPixels);
`
    },
    {
      stage: 'fragment',
      target: '#main-start',
      glsl: /* glsl */ `
  float circleEdge_distance = length(unitPosition);
  float circleEdge_stroke = (1.0 - innerUnitRadius) * outerRadiusPixels < ${MIN_STROKE_WIDTH} ? 0.0 :
    smoothstep(-circleEdge_blur, 0.0, circleEdge_distance - innerUnitRadius);
  float circleEdge_fillAlpha = scatterplot.filled * vFillColor.a * (1.0 - circleEdge_stroke);
  float circleEdge_strokeAlpha = vLineColor.a * circleEdge_stroke;
  float circleEdge_alpha = circleEdge_fillAlpha + circleEdge_strokeAlpha;
  circleEdge_color.rgb = (vFillColor.rgb * circleEdge_fillAlpha + vLineColor.rgb * circleEdge_strokeAlpha) /
    max(circleEdge_alpha, 1e-6);
  circleEdge_color.a = circleEdge_alpha;
  circleEdge_coverage = smoothstep(0.0, circleEdge_blur, 1.0 - circleEdge_distance);
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: -100,
      glsl: /* glsl */ `
  if (length(geometry.uv) > 1.0) {
    discard;
  }
  color = circleEdge_color;
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: 100,
      glsl: /* glsl */ `
  // The alpha of a picking color is not an opacity.
  if (picking.isActive < 0.5) {
    color.a *= circleEdge_coverage;
  }
`
    }
  ]
};

/** The WGSL of `circleEdgePlugin`, for the source of `applyCircleEdgeCoverage`. */
const circleEdgePluginWGSL: ShaderPlugin = {
  name: 'circleEdge',
  module: {
    name: 'circleEdge',
    // For `TerrainVisibilityExtension`.
    defines: {CIRCLE_EDGE: true},
    source: /* wgsl */ `
var<private> circleEdge_blur: f32;
var<private> circleEdge_color: vec4<f32>;
var<private> circleEdge_coverage: f32;

fn circleEdge_getColor(
  fillColor: vec4<f32>, strokeColor: vec4<f32>, centerDistance: f32, innerRadius: f32, strokeWidth: f32
) -> vec4<f32> {
  var stroke = 0.0;
  if (strokeWidth >= ${MIN_STROKE_WIDTH}) {
    stroke = smoothstep(-circleEdge_blur, 0.0, centerDistance - innerRadius);
  }
  let fillAlpha = scatterplot.filled * fillColor.a * (1.0 - stroke);
  let strokeAlpha = strokeColor.a * stroke;
  let alpha = fillAlpha + strokeAlpha;
  return vec4<f32>((fillColor.rgb * fillAlpha + strokeColor.rgb * strokeAlpha) / max(alpha, 1e-6), alpha);
}
`
  },
  injections: [
    {
      stage: 'fragment',
      target: '#main-start',
      order: -1,
      wgsl: /* wgsl */ `
  circleEdge_blur = 1.0 / (project.devicePixelRatio * varyings.outerRadiusPixels);
`
    },
    {
      stage: 'fragment',
      target: '#main-start',
      order: 1,
      wgsl: /* wgsl */ `
  circleEdge_color = circleEdge_getColor(
    varyings.vFillColor,
    varyings.vLineColor,
    length(varyings.unitPosition),
    varyings.innerUnitRadius,
    (1.0 - varyings.innerUnitRadius) * varyings.outerRadiusPixels
  );
  circleEdge_coverage = smoothstep(0.0, circleEdge_blur, 1.0 - length(varyings.unitPosition));
`
    },
    {
      stage: 'fragment',
      target: 'DECKGL_FILTER_COLOR',
      order: -100,
      wgsl: /* wgsl */ `
  if (length(geometry.uv) > 1.0) {
    discard;
  }
  *color = circleEdge_color;
`
    }
  ]
};

/**
 * Fades the edges of a circle at the end of the fragment shader. In the WGSL of ScatterplotLayer, the
 * highlight comes after the last hook.
 */
function applyCircleEdgeCoverage(source: string): string {
  const lastChange = 'fragColor = deckgl_premultiplied_alpha(fragColor);';
  return source.replace(lastChange, `fragColor.a *= circleEdge_coverage;\n  ${lastChange}`);
}

/**
 * Raises the blur of `circleEdgePlugin` to the blur of the circle, which `blur` reads from an attribute
 * of `vertexInputs` or of another plugin.
 */
function createCircleBlurPlugins(blur: string, vertexInputs?: ShaderPlugin['vertexInputs']) {
  const glsl: ShaderPlugin = {
    name: 'circleBlur',
    vertexInputs,
    injections: [
      {
        stage: 'vertex',
        target: '#main-end',
        glsl: `  circleEdge_blur = max(circleEdge_blur, ${blur});\n`
      }
    ]
  };
  const wgsl: ShaderPlugin = {
    name: 'circleBlur',
    vertexInputs,
    interStageVariables: {circleBlur_blur: {type: 'f32', interpolation: 'flat'}},
    injections: [
      {
        stage: 'vertex',
        target: 'DECKGL_FILTER_GL_POSITION',
        wgsl: `  circleBlur_blur = ${blur};\n`
      },
      {
        stage: 'fragment',
        target: '#main-start',
        wgsl: '  circleEdge_blur = max(circleEdge_blur, circleBlur_blur);\n'
      }
    ]
  };
  return {glsl, wgsl};
}

const CIRCLE_BLUR_PLUGINS = createCircleBlurPlugins('instanceCircleBlur', {instanceCircleBlur: 'f32'});
const CIRCLE_ZOOM_PAINT_BLUR_PLUGINS = createCircleBlurPlugins('instanceNextCircleSize.z');

/** The place of the circles of a style layer on a globe. */
type CircleGlobeProps = {
  /** Whether the square of each circle follows the sphere of a globe. */
  followsGlobe?: boolean;
};

/**
 * Moves the corners of a square from the plane that touches the globe at the center of the circle to
 * the sphere, as `globeRotateVector` of MapLibre GL JS does: a corner is as far from the center on the
 * sphere as it was on the plane. The order puts it after the extensions that change the size. A globe
 * view draws a map at a high zoom, where the square stays flat.
 *
 * MapLibre GL JS also cuts the square at the horizon. Here, a ninth of the square that crosses the
 * horizon is drawn as a whole. It is flat and inside the sphere, so it stays inside the edge of the globe.
 */
const circleGlobePlugin: ShaderPlugin = {
  name: 'circleGlobe',
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      order: 100,
      glsl: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE && !scatterplot.billboard) {
    vec2 circleGlobe_slope = tan(clamp(size.xy / GLOBE_RADIUS, -1.5, 1.5));
    size = GLOBE_RADIUS * normalize(vec3(circleGlobe_slope, 1.0)) + vec3(0.0, 0.0, size.z - GLOBE_RADIUS);
  }
`,
      wgsl: /* wgsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE && scatterplot.billboard == 0) {
    let slope = tan(clamp((*size).xy / GLOBE_RADIUS, vec2<f32>(-1.5), vec2<f32>(1.5)));
    *size = GLOBE_RADIUS * normalize(vec3<f32>(slope, 1.0))
      + vec3<f32>(0.0, 0.0, (*size).z - GLOBE_RADIUS);
  }
`
    }
  ]
};

/** What can hide the circles of a style layer on a terrain (see `createCircleTerrainPlugin`). */
type CircleTerrainProps = {
  /**
   * `ground` where only the terrain can hide the circles, `objects` where objects that stand on it, such
   * as buildings, can hide them too, and `none` without a terrain.
   */
  hiddenOnTerrainBy?: 'none' | 'ground' | 'objects';
};

/**
 * The depth of a circle on a terrain. MapLibre GL JS draws the complete circle where its center is
 * visible, and fades it where the ground is in front of the center (`calculate_visibility`). It reads
 * the depth of the ground from a texture. This plugin needs no texture: the depth test compares each
 * pixel of the circle with the ground, which is about horizontal around the center. So a pixel gets the
 * nearer of two depths: that of the center, and that of the horizontal plane through the center at this
 * pixel. With only the first, the ground hides the lower half of a circle that faces the viewer. With
 * only the second, a slope hides a part of a circle that lies on the map.
 *
 * The depths are linear functions of the position on the screen on each side of the center. So the square
 * of a circle needs a vertex at its center (see `_getModel`).
 *
 * @param slope - Multiplies the distance between the two depths. More than 1 is for ground with a slope.
 * @param tolerance - The part of its distance from the camera by which the ground can be in front of a
 * circle and not hide it. In the middle of a view, MapLibre GL JS starts to fade a circle at 0.004, and
 * draws half of its opacity at 0.04.
 */
function createCircleTerrainPlugin(slope: string, tolerance: string): ShaderPlugin {
  // The same expressions in GLSL and WGSL. All points are in clip space.
  const centerDepth = 'center.z * position.w / center.w';
  // The point of the plane that has the `xyw` of the vertex (Cramer's rule).
  const planeDepth = /* glsl */ `dot(
    position.xyw,
    center.z * normal + east.z * cross(north.xyw, center.xyw) + north.z * cross(center.xyw, east.xyw)
  ) / centerPlane`;
  const depth = `centerDepth + min(0.0, ${slope} * (planeDepth - centerDepth))`;
  // The `w` of the camera is 0 in a perspective view, and 1 in an orthographic view.
  const nearerDepth = `depth + ${tolerance} * (camera.z - camera.w * depth)`;
  return {
    name: 'circleTerrain',
    module: {
      name: 'circleTerrain',
      dependencies: [project],
      vs: /* glsl */ `
vec3 circleTerrain_offset;

float circleTerrain_getDepth(vec4 position, vec4 center, vec4 east, vec4 north, vec4 camera) {
  vec3 normal = cross(east.xyw, north.xyw);
  // This is 0 where the camera is in the plane.
  float centerPlane = dot(normal, center.xyw);
  if (center.w <= 0.0 || centerPlane == 0.0) {
    return position.z;
  }
  float centerDepth = ${centerDepth};
  float planeDepth = ${planeDepth};
  float depth = ${depth};
  return ${nearerDepth};
}
`,
      source: /* wgsl */ `
var<private> circleTerrain_offset: vec3<f32>;

fn circleTerrain_getDepth(
  position: vec4<f32>, center: vec4<f32>, east: vec4<f32>, north: vec4<f32>, camera: vec4<f32>
) -> f32 {
  let normal = cross(east.xyw, north.xyw);
  // This is 0 where the camera is in the plane.
  let centerPlane = dot(normal, center.xyw);
  if (center.w <= 0.0 || centerPlane == 0.0) {
    return position.z;
  }
  let centerDepth = ${centerDepth};
  let planeDepth = ${planeDepth};
  let depth = ${depth};
  return ${nearerDepth};
}
`
    },
    injections: [
      {
        // After all other changes of the size.
        stage: 'vertex',
        target: 'DECKGL_FILTER_SIZE',
        order: 200,
        glsl: '  circleTerrain_offset = size;\n',
        wgsl: '  circleTerrain_offset = *size;\n'
      },
      {
        stage: 'vertex',
        target: '#main-end',
        glsl: /* glsl */ `
  // A vertex outside of the clip volume stays there: a circle can be hidden, or too near.
  if (abs(gl_Position.z) < gl_Position.w) {
    vec4 circlePosition = gl_Position;
    // The directions of the horizontal plane.
    mat3x4 axes = mat3x4(project.viewProjectionMatrix);
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      axes = axes * project_get_orientation_matrix(geometry.position.xyz);
    }
    vec4 center = circlePosition - (scatterplot.billboard
      ? vec4(project_pixel_size_to_clipspace(circleTerrain_offset.xy), 0.0, 0.0)
      : axes * circleTerrain_offset);
    vec4 camera = project_common_position_to_clipspace(vec4(project.cameraPosition, 1.0));
    float depth = circleTerrain_getDepth(circlePosition, center, axes[0], axes[1], camera);
    gl_Position.z = max(-circlePosition.w, depth);
  }
`
      },
      {
        // The last change of the position: the shader of ScatterplotLayer calls this hook at its end.
        stage: 'vertex',
        target: 'DECKGL_FILTER_GL_POSITION',
        order: 100,
        wgsl: /* wgsl */ `
  // As in the GLSL shader.
  if ((*position).z < (*position).w) {
    var circlePosition = *position;
    let camera = project_common_position_to_clipspace(vec4<f32>(project.cameraPosition, 1.0));
    var axes = mat3x4<f32>(
      project.viewProjectionMatrix[0], project.viewProjectionMatrix[1], project.viewProjectionMatrix[2]
    );
    if (project.projectionMode == PROJECTION_MODE_GLOBE) {
      axes = axes * project_get_orientation_matrix(geometry.position.xyz);
      // project_globe_billboard_clipspace moved the circle in front of a globe without a terrain.
      let reference = project_common_position_to_clipspace(geometry.position);
      circlePosition.z = camera.z + (reference.z - camera.z) * circlePosition.w / reference.w;
    }
    if (circlePosition.z > 0.0) {
      let offset = select(
        axes * circleTerrain_offset,
        vec4<f32>(project_pixel_size_to_clipspace(circleTerrain_offset.xy), 0.0, 0.0),
        scatterplot.billboard != 0
      );
      let center = circlePosition - offset;
      let depth = circleTerrain_getDepth(circlePosition, center, axes[0], axes[1], camera);
      (*position).z = max(0.0, depth);
    }
  }
`
      }
    ]
  };
}

/** The plugins by what can hide the circles: with an exact depth, a building hides a circle close to it. */
const CIRCLE_TERRAIN_PLUGINS = {
  ground: createCircleTerrainPlugin('2.0', '0.04'),
  objects: createCircleTerrainPlugin('1.0', '0.004')
};

/** The order of the circles of all tiles (see `mergeCircleSubLayers`). */
type CircleSortProps = {
  /** The `circle-sort-key` of a row, in the layer of a tile. Null when the key is not from the data. */
  sortKey?: StyleAccessor<number> | null;
  /** Returns the tile of a row, in a layer that draws the circles of more than one tile. */
  getRowTile?: ((index: number) => CircleTile) | null;
};

/** The props that `ZoomPaintScatterplotLayer` adds to those of deck.gl's layer. */
type CircleProps = CircleZoomPaintProps &
  CircleBlurProps &
  CircleGlobeProps &
  CircleTerrainProps &
  CircleSortProps;

/** Draws circles with the edges of MapLibre GL JS, and with continuous paint when the style needs it. */
class ZoomPaintScatterplotLayer extends ScatterplotLayer<any, CircleProps> {
  static layerName = 'ZoomPaintScatterplotLayer';
  static defaultProps: DefaultProps<ScatterplotLayerProps & CircleProps> = {
    ...ScatterplotLayer.defaultProps,
    circleZoomPaint: {type: 'function', value: null, optional: true, ignore: false},
    getNextCircleSize: {type: 'accessor', value: [0, 0, 0]},
    getNextCircleFillColor: {type: 'accessor', value: [0, 0, 0, 0]},
    getNextCircleLineColor: {type: 'accessor', value: [0, 0, 0, 0]},
    hasBlur: false,
    getBlur: {type: 'accessor', value: 0},
    followsGlobe: false,
    hiddenOnTerrainBy: 'none',
    sortKey: {type: 'object', value: null, optional: true, ignore: true},
    getRowTile: {type: 'function', value: null, optional: true}
  };

  /** Adds the edge, blur, globe, terrain and paint plugins alongside all of the inherited extension shaders. */
  getShaders() {
    const shaders = super.getShaders();
    const {circleZoomPaint, hiddenOnTerrainBy = 'none'} = this.props;
    // A layer that draws the columns of an application has no attribute for the blur, and draws the
    // flat square of ScatterplotLayer.
    const hasColumns = Boolean(this.state?.columns);
    const hasBlur = this.props.hasBlur && !hasColumns;
    const followsGlobe = this.props.followsGlobe && !hasColumns;
    const webgpu = this.context.device.type === 'webgpu';
    if (webgpu) {
      shaders.source = applyCircleEdgeCoverage(shaders.source);
      if (circleZoomPaint) shaders.source = applyCircleZoomPaint(shaders.source);
    }
    const blurPlugins = circleZoomPaint ? CIRCLE_ZOOM_PAINT_BLUR_PLUGINS : CIRCLE_BLUR_PLUGINS;
    shaders.plugins = [
      ...(shaders.plugins || []),
      webgpu ? circleEdgePluginWGSL : circleEdgePlugin,
      ...(hasBlur ? [webgpu ? blurPlugins.wgsl : blurPlugins.glsl] : []),
      ...(followsGlobe ? [circleGlobePlugin] : []),
      ...(hiddenOnTerrainBy === 'none' ? [] : [CIRCLE_TERRAIN_PLUGINS[hiddenOnTerrainBy]]),
      ...(circleZoomPaint ? [webgpu ? circleZoomPaintPluginWGSL : circleZoomPaintPlugin] : [])
    ];
    return shaders;
  }

  /** Divides the square of a circle that follows the sphere of a globe, or that is on a terrain. */
  protected _getModel() {
    const model = super._getModel();
    const followsGlobe = Boolean(this.props.followsGlobe);
    const isOnTerrain = this.props.hiddenOnTerrainBy !== 'none';
    if ((followsGlobe || isOnTerrain) && !this.state.columns) {
      (model as Model).setGeometry(createSquareGeometry(followsGlobe, isOnTerrain));
    }
    return model;
  }

  initializeState(): void {
    super.initializeState();
    recordOwnAttributes(this);
  }

  /** Updates the attribute layout before a style edit switches the model's shader. */
  updateState(params: UpdateParameters<this>): void {
    updateExtensionState(this);
    const manager = this.getAttributeManager();
    if (!manager) {
      super.updateState(params);
      // The application took its columns away, and the layer has attributes again.
      if (this.getAttributeManager()) this.updateState(params);
      return;
    }
    const {circleZoomPaint, hasBlur, followsGlobe, hiddenOnTerrainBy} = params.props;
    // With a zoom paint, a blur changes the shader and no attribute.
    let modelChanged =
      hasBlur !== params.oldProps.hasBlur ||
      followsGlobe !== params.oldProps.followsGlobe ||
      hiddenOnTerrainBy !== params.oldProps.hiddenOnTerrainBy;
    for (const [attributes, enabled] of [
      [CIRCLE_ZOOM_ATTRIBUTES, Boolean(circleZoomPaint)],
      [CIRCLE_BLUR_ATTRIBUTES, Boolean(hasBlur && !circleZoomPaint)]
    ] as const) {
      const names = Object.keys(attributes);
      if (enabled !== names[0] in manager.getAttributes()) {
        if (enabled) {
          manager.addInstanced(attributes);
        } else {
          manager.remove(names);
        }
        modelChanged = true;
      }
    }
    if (modelChanged) {
      params = {...params, changeFlags: {...params.changeFlags, extensionsChanged: true}};
    }
    super.updateState(params);
  }

  /**
   * The largest distance from the position of a circle to its outer edge, in pixels, or `Infinity` if
   * it is not known.
   */
  getReach(viewport: Viewport): number {
    const {circleZoomPaint, radiusScale, radiusMinPixels, lineWidthScale, lineWidthMinPixels} = this.props;
    const fillTranslate = getFillTranslateAtZoom(this.props as FillTranslateExtensionProps, getStyleZoom(viewport));
    if (this.props.radiusUnits !== 'pixels' || this.props.lineWidthUnits !== 'pixels') {
      return Infinity;
    }
    /** The largest absolute value of each component of an attribute. */
    const getMaximum = (name: string): number[] => {
      const [lowest, highest] = this.getAttributeManager()?.getAttributes()[name]?.getBounds() ?? [];
      return highest?.map((value, index) => Math.max(value, -lowest![index])) ?? [Infinity, Infinity];
    };
    const sizes = [[getMaximum('instanceRadius')[0], getMaximum('instanceLineWidths')[0]]];
    if (circleZoomPaint) {
      sizes.push(getMaximum('instanceNextCircleSize'), circleZoomPaint(getStyleZoom(viewport)).size);
    }
    const radius = Math.max(...sizes.map(size => size[0]));
    const lineWidth = Math.max(...sizes.map(size => size[1]));
    // As in the shaders: the middle of the stroke is on the radius of the layer. A paint that changes
    // with the zoom has the radius of the style, so its shader adds half of the stroke.
    const strokeRadius = circleZoomPaint ? radius + lineWidth / 2 : radius;
    // On a globe, the pixels of a translation are those of a Web Mercator map: the longest at the equator.
    const translateScale = isGlobeViewport(viewport)
      ? 1 / Math.cos(((viewport as Viewport & {latitude: number}).latitude * Math.PI) / 180)
      : 1;
    return (
      Math.max(strokeRadius * radiusScale, radiusMinPixels) +
      Math.max(lineWidth * lineWidthScale, lineWidthMinPixels) / 2 +
      Math.hypot(...fillTranslate) * translateScale +
      Math.hypot(...getMaximum('instancePixelOffset'))
    );
  }

  /** Adds the tile of a circle that a layer for all tiles draws. The layer of a tile has it in its props. */
  getPickingInfo(params: GetPickingInfoParams): PickingInfo {
    const info: PickingInfo & {tile?: CircleTile} = super.getPickingInfo(params);
    const {getRowTile} = this.props;
    if (getRowTile && info.index >= 0) {
      info.tile = getRowTile(info.index);
    }
    return info;
  }

  /** Evaluates layer-wide paint and composite factors for the viewport being drawn. */
  draw(options: Parameters<ScatterplotLayer['draw']>[0]): void {
    if (this.props.circleZoomPaint) {
      this.setShaderModuleProps({
        circleZoomPaint: this.props.circleZoomPaint(getStyleZoom(this.context.viewport))
      });
    }
    super.draw(options);
  }
}

/** Compiles the draw-time values and upper endpoint accessors of one circle style layer. */
function getCircleZoomPaint(
  styleLayer: BasemapStyleLayer,
  zoom: number,
  featureState?: FeatureStateLookup
) {
  const radius = compileZoomPaintProperty(styleLayer, CIRCLE_RADIUS);
  const width = compileZoomPaintProperty(styleLayer, CIRCLE_STROKE_WIDTH);
  const fill = compileZoomPaintProperty(styleLayer, CIRCLE_FILL_COLOR);
  const line = compileZoomPaintProperty(styleLayer, CIRCLE_STROKE_COLOR);
  const properties = [radius, width, fill, line];
  if (properties.every(property => !property.isZoomDependent)) {
    return null;
  }

  const bucket = getZoomBucket(zoom);
  const upper = bucket + STYLE_ZOOM_STEP;
  /** Converts an evaluated color to normalized RGBA, or selects the attributes. */
  const normalize = (color?: number[]) => color?.map(channel => channel / 255) ?? [0, 0, 0, -1];
  /** Only composite values need another attribute sample. */
  const composite = (property: (typeof properties)[number]) =>
    property.isZoomDependent && property.isFeatureDependent;
  /** Unchanged paint stays in its original attribute. */
  const atZoom = <T>(property: ReturnType<typeof compileZoomPaintProperty<T>>, viewportZoom: number) =>
    property.isZoomDependent ? property.evaluate(viewportZoom) : undefined;
  /** Evaluates the paint uniforms at the viewport zoom, relative to this sublayer's attributes. */
  // The color, picking and highlight passes of a frame draw at the same zoom: evaluate once.
  let last: {zoom: number; paint: CircleZoomPaint} | null = null;
  const evaluate = (viewportZoom: number): CircleZoomPaint => {
    const paintZoom = getZoomPaintZoom(viewportZoom, zoom);
    if (last?.zoom !== paintZoom) {
      last = {
        zoom: paintZoom,
        paint: {
          size: [atZoom(radius, paintZoom) ?? -1, atZoom(width, paintZoom) ?? -1],
          fillColor: normalize(atZoom(fill, paintZoom)),
          lineColor: normalize(atZoom(line, paintZoom)),
          blend: properties.map(property =>
            getZoomInterpolationFactor(property.interpolation, paintZoom, bucket, upper)
          )
        }
      };
    }
    return last.paint;
  };
  /** Builds a per-feature accessor at the upper endpoint. */
  const next = <T>(property: PaintProperty<T>) =>
    getStyleAccessor(styleLayer, property.names, upper, property.combine, featureState, {
      exactZoom: true,
      stepZoom: bucket
    });

  return {
    evaluate,
    widthChangesWithZoom: width.isZoomDependent,
    size: composite(radius) || composite(width)
      ? next({
          names: [...CIRCLE_RADIUS.names, ...CIRCLE_STROKE_WIDTH.names],
          combine: ([r, w]): [number, number] =>
            [CIRCLE_RADIUS.combine([r]), CIRCLE_STROKE_WIDTH.combine([w])]
        })
      : null,
    fill: composite(fill) ? next(CIRCLE_FILL_COLOR) : null,
    line: composite(line) ? next(CIRCLE_STROKE_COLOR) : null
  };
}

/** Joins the accessor of the next sizes and that of the blur, which share one attribute. */
function getCircleSizeAndBlur(
  size: StyleAccessor<[number, number]> | null,
  blur: StyleAccessor<number> | null
): StyleAccessor<[number, number, number]> | null {
  if (!size && !blur) {
    return null;
  }
  const {value: sizes} = size ?? {value: [0, 0] as [number, number]};
  const {value: part} = blur ?? {value: 0};
  if (typeof sizes !== 'function' && typeof part !== 'function') {
    return {value: [...sizes, part]};
  }
  return {
    value: row => [
      ...(typeof sizes === 'function' ? sizes(row) : sizes),
      typeof part === 'function' ? part(row) : part
    ],
    updateTrigger: `${size?.updateTrigger ?? ''}|${typeof part === 'function' ? blur?.updateTrigger : part}`
  };
}

/**
 * The height of the ground at a point in common space, as deck.gl's terrain adds it to a circle: 0 without
 * a height map and past its edges. On a globe, `direction` is the vector that the height goes along. The functions need the terrain of deck.gl in the shader, so only a layer
 * with a `TerrainExtension` can have this plugin (see `hasTerrainExtension`).
 */
const circleGroundPlugin: ShaderPlugin = {
  name: 'circleGround',
  module: {
    name: 'circleGround',
    dependencies: [project],
    source: /* wgsl */ `
fn circleGround_getOffset(point: vec3<f32>, direction: vec3<f32>) -> vec3<f32> {
  if (terrain.mode != TERRAIN_MODE_USE_HEIGHT_MAP) {
    return vec3<f32>(0.0);
  }
  if (project.projectionMode == PROJECTION_MODE_GLOBE ||
      project.projectionMode == PROJECTION_MODE_GLOBE_METER_OFFSETS) {
    let height = terrain_get_height(vec3<f32>(terrain_globe_to_mercator(point), 0.0));
    return normalize(direction) * height * terrain_globe_latitude_scale(point) * PI;
  }
  return vec3<f32>(0.0, 0.0, terrain_get_height(point));
}
`
  },
  injections: [
    {
      stage: 'vertex',
      target: '#decl',
      // After the terrain of deck.gl.
      order: 100,
      glsl: /* glsl */ `
vec3 circleGround_getOffset(vec3 point, vec3 direction) {
  if (terrain.mode != TERRAIN_MODE_USE_HEIGHT_MAP) {
    return vec3(0.0);
  }
  bool isGlobe = project.projectionMode == PROJECTION_MODE_GLOBE ||
    project.projectionMode == PROJECTION_MODE_GLOBE_METER_OFFSETS;
  vec2 place = isGlobe ? terrain_globe_to_mercator(point) : point.xy;
  vec2 texCoords = (place - terrain.bounds.xy) / terrain.bounds.zw;
  if (clamp(texCoords, 0.0, 1.0) != texCoords) {
    return vec3(0.0);
  }
  float height = texture(terrain_map, texCoords).r;
  return isGlobe
    ? normalize(direction) * height * terrain_globe_latitude_scale(point) * PI
    : vec3(0.0, 0.0, height);
}
`
    }
  ]
};

/**
 * After `fillTranslateModule` (both `order: -1`, in that order). On a globe, a circle that faces the
 * viewer gets the depth adjustment of deck.gl's billboards at the moved center, and that center decides if
 * the globe hides it. The square of a circle on the ground turns with the ground from the old center to the
 * new one, so it keeps its size: a corner that moves alone gets the scale of a Web Mercator map at its
 * latitude. The injections after it get the moved position: on a terrain, deck.gl calculates the
 * clip-space position again, from `geometry.position`.
 */
const circleTranslateGlobeModule = createShaderInjectionPlugin({
  name: 'circleTranslateGlobe',
  dependencies: [project],
  inject: {
    'vs:#decl': /* glsl */ `
vec4 circleTranslate_getCorner(vec4 corner, vec3 worldPosition) {
  vec3 center = project_position(worldPosition);
  vec3 moved = fillTranslate_getPosition(vec4(center, 1.0)).xyz;
  return vec4(moved + fillTranslate_turn(corner.xyz - center, center, moved), corner.w);
}
bool circleTranslate_isOccluded(vec3 center) {
  return project_globe_is_occluded(fillTranslate_getPosition(vec4(center, 1.0)).xyz);
}
// ScatterplotLayer tests the center of a circle that faces the viewer after the position hook.
#define project_globe_is_occluded circleTranslate_isOccluded
`,
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: -1,
      injection: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0)) {
    if (project.projectionMode == PROJECTION_MODE_GLOBE && !scatterplot.billboard) {
      geometry.position = circleTranslate_getCorner(geometry.position, geometry.worldPosition);
      position = project_common_position_to_clipspace(geometry.position);
    } else {
      geometry.position = fillTranslate_getPosition(geometry.position);
      if (scatterplot.billboard) {
        position = project_globe_billboard_clipspace(position, geometry.position.xyz);
      }
    }
  }
`
    }
  }
});

/** The WGSL of `fillTranslateModule` and `circleTranslateGlobeModule` for a circle. */
const circleTranslatePluginWGSL: ShaderPlugin = {
  name: 'circleTranslate',
  module: {
    name: 'circleTranslate',
    dependencies: [fillTranslateModuleWGSL],
    source: /* wgsl */ `
var<private> circleTranslate_center: vec4<f32>;
var<private> circleTranslate_offset: vec2<f32>;

fn circleTranslate_getCorner(corner: vec4<f32>, worldPosition: vec3<f32>) -> vec4<f32> {
  if (project.projectionMode != PROJECTION_MODE_GLOBE) {
    return fillTranslate_getPosition(corner);
  }
  let center = project_position_vec3_f32(worldPosition);
  let moved = fillTranslate_getPosition(vec4<f32>(center, 1.0)).xyz;
  return vec4<f32>(moved + fillTranslate_turn(corner.xyz - center, center, moved), corner.w);
}
`
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the extensions that change the size.
      order: 200,
      wgsl: /* wgsl */ `
  // For a circle that faces the viewer, the geometry holds the center only at this hook.
  circleTranslate_center = geometry.position;
  circleTranslate_offset = (*size).xy;
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: -1,
      wgsl: /* wgsl */ `
  if (any(fillTranslate.offset != vec2<f32>(0.0))) {
    if (scatterplot.billboard == 0) {
      *position = project_common_position_to_clipspace(
        circleTranslate_getCorner(geometry.position, geometry.worldPosition)
      );
    } else {
      // The shader hid the circle if the globe hides its old center: make the position again.
      let moved = fillTranslate_getPosition(circleTranslate_center);
      let corner = vec4<f32>(project_pixel_size_to_clipspace(circleTranslate_offset), 0.0, 0.0);
      *position = select(
        project_globe_billboard_clipspace(project_common_position_to_clipspace(moved), moved.xyz) + corner,
        vec4<f32>(0.0, 0.0, 2.0, 1.0),
        project_globe_is_occluded(moved.xyz)
      );
    }
  }
`
    }
  ]
};

/**
 * After deck.gl's terrain, which raises a circle by the height of the ground at its original center: gives a
 * translated circle the height of the ground at its moved center, as MapLibre GL JS does.
 */
const circleTranslateGroundPlugin: ShaderPlugin = {
  name: 'circleTranslateGround',
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      order: 1,
      glsl: /* glsl */ `
  if (fillTranslate.offset != vec2(0.0)) {
    vec3 circleGround_center = project_position(vec3(geometry.worldPosition.xy, 0.0));
    vec3 circleGround_moved = fillTranslate_getPosition(vec4(circleGround_center, 1.0)).xyz;
    // The terrain raised the translated position.
    vec3 circleGround_up = geometry.position.xyz;
    position += project.viewProjectionMatrix * vec4(
      circleGround_getOffset(circleGround_moved, circleGround_up) -
        circleGround_getOffset(circleGround_center, circleGround_up),
      0.0
    );
  }
`,
      wgsl: /* wgsl */ `
  if (any(fillTranslate.offset != vec2<f32>(0.0))) {
    let center = project_position_vec3_f32(vec3<f32>(geometry.worldPosition.xy, 0.0));
    let moved = fillTranslate_getPosition(vec4<f32>(center, 1.0)).xyz;
    // The terrain raised the original position. The difference of two positions has the depth range of WebGPU.
    let raised = moved + circleGround_getOffset(center, center);
    let ground = moved + circleGround_getOffset(moved, moved);
    *position += project_common_position_to_clipspace(vec4<f32>(ground, 1.0)) -
      project_common_position_to_clipspace(vec4<f32>(raised, 1.0));
  }
`
    }
  ]
};

/**
 * `circle-translate` and `circle-translate-anchor` for a `ScatterplotLayer`: the offset of
 * `FillTranslateExtension`, which moves a circle's center on the ground, turned with the map or
 * with the viewport, as MapLibre GL JS moves it in tile units, on WebGL and WebGPU.
 */
export class CircleTranslateExtension extends FillTranslateExtension {
  static extensionName = 'CircleTranslateExtension';

  getShaders(this: Layer) {
    const groundPlugins = hasTerrainExtension(this.props.extensions) ? [circleGroundPlugin, circleTranslateGroundPlugin] : [];
    if (this.context.device.type === 'webgpu') {
      return {plugins: [circleTranslatePluginWGSL, ...groundPlugins]};
    }
    const {plugins} = FillTranslateExtension.prototype.getShaders.call(this);
    return {plugins: [...plugins, circleTranslateGlobeModule, ...groundPlugins]};
  }
}

const CIRCLE_TRANSLATE_EXTENSION = new CircleTranslateExtension();

/**
 * `circle-pitch-scale: viewport`. ScatterplotLayer sizes a circle in pixels at the focal distance, and the
 * perspective divide then shrinks it with its depth, which is the `map` scale. The clip-space w of the
 * center over the focal distance cancels that: the circle keeps its size in screen pixels. `translated`
 * reads the center where `fillTranslate_getPosition` of `CircleTranslateExtension` moves it, and
 * `onTerrain` reads it at the height of the ground there.
 */
function createCirclePitchScaleViewportPlugin(translated: boolean, onTerrain: boolean): ShaderPlugin {
  const change = [
    translated ? 'circlePitchScale_common = fillTranslate_getPosition(circlePitchScale_common);' : '',
    onTerrain
      ? 'circlePitchScale_common += vec4(circleGround_getOffset(circlePitchScale_common.xyz, circlePitchScale_common.xyz), 0.0);'
      : ''
  ].join('\n  ');
  return {
    name: `circlePitchScaleViewport${translated ? 'Translated' : ''}${onTerrain ? 'OnTerrain' : ''}`,
    module: {name: 'circlePitchScaleViewport', dependencies: [project]},
    injections: [
      {
        stage: 'vertex',
        target: 'DECKGL_FILTER_SIZE',
        glsl: /* glsl */ `
  vec4 circlePitchScale_common = project_position(vec4(geometry.worldPosition, 1.0));
  ${change}
  vec4 circlePitchScale_center = project_common_position_to_clipspace(circlePitchScale_common);
  size *= circlePitchScale_center.w / project.focalDistance;
`,
        wgsl: /* wgsl */ `
  var circlePitchScale_common = vec4<f32>(project_position_vec3_f32(geometry.worldPosition), 1.0);
  ${change}
  let circlePitchScale_center = project_common_position_to_clipspace(circlePitchScale_common);
  *size = *size * (circlePitchScale_center.w / project.focalDistance);
`
      }
    ]
  };
}

/** The plugins of `CirclePitchScaleViewportExtension`, by translation and then by terrain. */
const CIRCLE_PITCH_SCALE_VIEWPORT_PLUGINS = [false, true].map(translated =>
  [false, true].map(onTerrain => createCirclePitchScaleViewportPlugin(translated, onTerrain))
);

/** The options of `CirclePitchScaleViewportExtension`. */
type CirclePitchScaleViewportOptions = {
  /**
   * Whether the layer also has `CircleTranslateExtension`, listed before this extension: the size
   * is then set by the depth of the translated center.
   */
  translated: boolean;
};

/**
 * `circle-pitch-scale: viewport` for a `ScatterplotLayer`, on WebGL and WebGPU: the circle keeps
 * its size in screen pixels under pitch, whether it faces the viewer or lies on the map or the
 * globe, and wherever `circle-translate` moves it. See MapLibre GL JS's circle vertex shader.
 */
class CirclePitchScaleViewportExtension extends LayerExtension<CirclePitchScaleViewportOptions> {
  static extensionName = 'CirclePitchScaleViewportExtension';

  constructor(options: CirclePitchScaleViewportOptions) {
    super(options);
  }

  getShaders(this: Layer, extension: this) {
    const plugins = CIRCLE_PITCH_SCALE_VIEWPORT_PLUGINS[Number(extension.opts.translated)];
    return {plugins: hasTerrainExtension(this.props.extensions) ? [circleGroundPlugin, plugins[1]] : [plugins[0]]};
  }
}

/** Shared by every sublayer, so that deck.gl does not see their extensions change. */
const CIRCLE_PITCH_SCALE_VIEWPORT_EXTENSION = new CirclePitchScaleViewportExtension({translated: false});

/** The same, for a sublayer with `CIRCLE_TRANSLATE_EXTENSION`. */
const CIRCLE_PITCH_SCALE_VIEWPORT_TRANSLATED_EXTENSION = new CirclePitchScaleViewportExtension({
  translated: true
});

const pointFeatureCache = new WeakMap<any[], any[]>();

/** The key of the feature that a row of `getPointFeatures` with a `position` was made from. */
const SOURCE_FEATURE = Symbol('source feature');

/** The feature of a row of a circle sublayer: a feature with more than one circle has a row for each. */
export function getCircleFeature(row: any): any {
  return row[SOURCE_FEATURE] ?? row;
}

/** The features of the circles: one for each point, and for each vertex of a line or polygon. */
function getPointFeatures(features: any[], tileFeatures: object): any[] {
  const cached = pointFeatureCache.get(features);
  if (cached) {
    return cached;
  }
  const points = features.every(feature => feature.geometry?.type === 'Point')
    ? features
    : features.flatMap(feature => {
        if (feature.geometry?.type === 'Point') {
          return [feature];
        }
        const positions: number[][] =
          feature.geometry?.type === 'MultiPoint'
            ? feature.geometry.coordinates
            : getVerticesInTile(feature, tileFeatures);
        return positions.map(position =>
          setFeatureOrigin({...feature, position, [SOURCE_FEATURE]: feature}, feature)
        );
      });
  pointFeatureCache.set(features, points);
  return points;
}

/** The position of a row of `getPointFeatures`. */
function getCirclePosition(row: any): number[] {
  return row.position ?? row.geometry.coordinates;
}

/** Whether `layer` draws the circles of one tile (see `createCircleSubLayer`). */
export function isCircleSubLayer(layer: Layer): layer is ZoomPaintScatterplotLayer {
  return layer instanceof ZoomPaintScatterplotLayer;
}

const pickableRowCache = new WeakMap<any[], any[]>();

/**
 * The rows of the circles with the index that deck.gl picks for each: the first row of its feature.
 * A feature with more than one circle is then picked once, and highlighted as a whole.
 */
function getPickableRows(rows: any[]): any[] {
  const cached = pickableRowCache.get(rows);
  if (cached) {
    return cached;
  }
  let pickableRows = rows;
  if (rows.some(row => row.position)) {
    const firstRows = new Map<object, number>();
    const rowIndexes = new Uint32Array(rows.length);
    rows.forEach((row, index) => {
      const feature = getCircleFeature(row);
      if (!firstRows.has(feature)) {
        firstRows.set(feature, index);
      }
      rowIndexes[index] = firstRows.get(feature)!;
    });
    if (firstRows.size < rows.length) {
      pickableRows = Object.assign([...rows], {attributes: {rowIndexes: {value: rowIndexes, size: 1}}});
    }
  }
  pickableRowCache.set(rows, pickableRows);
  return pickableRows;
}

/** The tile of a circle. */
type CircleTile = {index: {x: number; y: number; z: number}};

/** The layer of the circles of a style layer in one tile (see `createCircleSubLayer`). */
export type CircleSource = {tile: CircleTile; layer: Layer<any>};

/** The circles of a style layer from more than one tile (see `mergeCircleSubLayers`). */
export type MergedCircles = {
  sources: CircleSource[];
  /** The places of the tiles over those of a lower zoom level, as a text. */
  coverKey: string;
  /** The update trigger of the keys. */
  keyTrigger: unknown;
  circles: MergedCircle[];
  layer: Layer<any>;
};

/** A circle of a merged layer: a row of the layer of a tile. */
type MergedCircle = {
  /** The place of the tile in `sources`. */
  source: number;
  /** The place of the row in the data of the tile. */
  index: number;
  row: any;
  key: number;
  position: number[];
};

/**
 * The largest distance of a tile from the first tile of a merged layer, in pixels. On a map, the distance of
 * the first tile from the center of the view has 32 bits: here it is exact to a sixteenth of a pixel.
 */
const MAX_TILE_DISTANCE = 2 ** 20;

/**
 * Whether the circles of `source` can be in a layer with those of `first` at a zoom. On a map where the two
 * ends of the world meet, the tiles of one end are as far from those of the other as the world is wide.
 */
export function canMergeCircles(first: CircleSource, source: CircleSource, zoom: number): boolean {
  const distance = source.layer.props.coordinateOrigin[0] - first.layer.props.coordinateOrigin[0];
  return Math.abs(distance) * 2 ** zoom <= MAX_TILE_DISTANCE;
}

/**
 * Whether the circles of `layer` draw in the order of a `circle-sort-key` from the data. A tile draws its
 * circles when an application gives their positions, which can be parts of the tile.
 */
export function isSortedCircleLayer(layer: Layer<any>): boolean {
  return (
    isCircleSubLayer(layer) &&
    Boolean(layer.props.sortKey) &&
    (layer.props.getPosition as unknown) === getCirclePosition
  );
}

/** Whether a prop is a column, such as an Arrow vector, with a value for each row. An array is one value. */
function isColumn(value: unknown): boolean {
  const isValue = Array.isArray(value) || ArrayBuffer.isView(value);
  return typeof value === 'object' && value !== null && 'length' in value && !isValue;
}

/** The values of the accessors for the rows of a tile, by the name of the accessor. */
const rowValueCache = new WeakMap<any[], Map<string, {trigger: unknown; values: any[]}>>();

/** Evaluates an accessor for the rows of a tile, one time for each value of its update trigger. */
function getRowValues(rows: any[], name: string, trigger: unknown, accessor: Function): any[] {
  const cache = rowValueCache.get(rows) ?? new Map<string, {trigger: unknown; values: any[]}>();
  rowValueCache.set(rows, cache);
  let entry = cache.get(name);
  if (!entry || entry.trigger !== trigger) {
    entry = {
      trigger,
      values: rows.map((row, index) => accessor(row, {index, data: rows, target: []}))
    };
    cache.set(name, entry);
  }
  return entry.values;
}

/**
 * The accessors of a merged layer. When a tile comes, deck.gl reads the values of all circles again. The
 * accessors of `paint` are evaluated for the rows of the new tile only.
 */
function getMergedAccessors(
  paint: Layer<any>,
  sources: CircleSource[],
  circles: MergedCircle[]
): Record<string, unknown> {
  const accessors: Record<string, unknown> = {};
  const {updateTriggers} = paint.props;
  for (const [name, trigger] of Object.entries(updateTriggers)) {
    const accessor = paint.props[name];
    // The style has a string for each accessor. An application can have other triggers, and one for `all`.
    if (typeof accessor === 'function' && typeof trigger === 'string' && updateTriggers.all === undefined) {
      let values: unknown[][] | null = null;
      accessors[name] = (_: unknown, info: {index: number}) => {
        values ??= sources.map(({layer}) => getRowValues(layer.props.data, name, trigger, accessor));
        const {source, index} = circles[info.index];
        return values[source][index];
      };
    }
  }
  return accessors;
}

/** The place of a circle in the world, as shares of its width from its northwest corner. */
function getWorldShares(position: number[], {x, y, z}: CircleTile['index'], isLocal: boolean): number[] {
  if (isLocal) {
    return [(x + position[0]) / 2 ** z, (y + position[1]) / 2 ** z];
  }
  const [east, north] = lngLatToMercatorWorld(position);
  // The rounding removes the errors of the conversion, so that the edges of the tiles are exact.
  return [east, MERCATOR_WORLD_SIZE - north].map(
    value => Math.round((value / MERCATOR_WORLD_SIZE) * 2 ** 40) / 2 ** 40
  );
}

/** Whether a place is in a cover. As in a tile, the west and the north edge are a part of it. */
function isInCover([x, y]: number[], {west, north, east, south}: TileCover): boolean {
  // The last tiles have the edge of the world too.
  return x >= west && (x < east || east === 1) && y >= north && (y < south || south === 1);
}

/**
 * The circles of the tiles of `sources`, in the order of their keys. A tile can wait for its update at a new
 * zoom step. So all keys are those of `sortKey`. The circles below a tile of a higher zoom level are left out.
 */
function sortCircles(
  sources: CircleSource[],
  sortKey: StyleAccessor<number>,
  covers: readonly TileCover[]
): MergedCircle[] {
  // On a map, the positions are parts of a tile: those of all tiles become parts of the first one.
  const isLocal = sources[0].layer.props.coordinateSystem === 'cartesian';
  const origin = sources[0].tile.index;
  const circles = sources.flatMap(({tile, layer}, source) => {
    const {data} = layer.props;
    const {x, y, z} = tile.index;
    const scale = 2 ** (origin.z - z);
    const tileCovers = covers.filter(({tileSize}) => tileSize < 1 / 2 ** z);
    const keys = getRowValues(data, 'sortKey', sortKey.updateTrigger, sortKey.value as Function);
    const tileCircles: MergedCircle[] = [];
    data.forEach((row: any, index: number) => {
      let position = getCirclePosition(row);
      if (tileCovers.length > 0) {
        const place = getWorldShares(position, tile.index, isLocal);
        if (tileCovers.some(cover => isInCover(place, cover))) return;
      }
      if (isLocal) {
        const [u, v, height = 0] = position;
        // A circle in the buffer of a tile is a circle of its neighbor too.
        if (!(u >= 0 && u < 1 && v >= 0 && v < 1)) return;
        position = [(x + u) * scale - origin.x, (y + v) * scale - origin.y, height];
      }
      tileCircles.push({source, index, row, key: keys[index], position});
    });
    return tileCircles;
  });
  // `Array.prototype.sort` is stable.
  return circles.sort((a, b) => a.key - b.key);
}

/**
 * Joins the circles of a style layer in more than one tile in one layer, in the order of their
 * `circle-sort-key`. MapLibre GL JS makes one draw call for each key in each tile, and sorts the draw
 * calls of all tiles by their key. One sorted layer needs one draw call only. deck.gl builds its
 * attributes again when a tile comes or goes.
 *
 * @param sources - The layers of the tiles, which are not drawn. Circles with the same key draw in the
 * order of their tiles.
 * @param paint - The layer that has the paint: that of the current zoom step.
 * @param covers - The tiles that the view draws over those of a lower zoom level (see `TileCovers`).
 * @param previous - The last result for this id. It is returned when nothing changed.
 */
export function mergeCircleSubLayers(
  id: string,
  sources: CircleSource[],
  paint: Layer<any>,
  covers: readonly TileCover[],
  previous?: MergedCircles
): MergedCircles {
  const coverKey = covers
    .map(({west, north, east, south, tileSize}) => [west, north, east, south, tileSize].join(' '))
    .join();
  const isSame = (isEqual: (a: CircleSource, b: CircleSource) => boolean) =>
    previous?.coverKey === coverKey &&
    previous.sources.length === sources.length &&
    sources.every((source, index) => isEqual(source, previous.sources[index]));
  if (previous && isSame((a, b) => a.layer === b.layer)) {
    return previous;
  }
  const {sortKey} = paint.props;
  // With the same rows and keys, deck.gl keeps the attributes that do not change with the paint.
  const isSameData =
    sortKey.updateTrigger === previous?.keyTrigger &&
    isSame((a, b) => a.tile === b.tile && a.layer.props.data === b.layer.props.data);
  const circles = previous && isSameData ? previous.circles : sortCircles(sources, sortKey, covers);
  const {coordinateOrigin, modelMatrix} = sources[0].layer.props;
  const layer = paint.clone({
    ...getMergedAccessors(paint, sources, circles),
    id,
    data: previous && isSameData ? previous.layer.props.data : getPickableRows(circles.map(({row}) => row)),
    getPosition: (_: unknown, {index}: {index: number}) => circles[index].position,
    getRowTile: (index: number) => sources[circles[index].source].tile,
    sortKey: null,
    tile: null,
    coordinateOrigin,
    modelMatrix,
    // The layer of a tile on a map does not draw the circles in the buffer of the tile.
    extensions: paint.props.extensions.filter((extension: unknown) => !(extension instanceof ClipExtension))
  } as any);
  return {sources, coverKey, keyTrigger: sortKey.updateTrigger, circles, layer};
}

type GlobeTileBounds = {west: number; north: number; east: number; south: number};

const southLimit = -Math.atan(Math.sinh(Math.PI)) * (180 / Math.PI);
const globePointCache = new WeakMap<any[], {
  bounds: GlobeTileBounds;
  wrapped: boolean;
  points: any[];
}>();

/** Keep one copy of each center in the tile buffer. Tile y increases to the south. */
function getGlobePoints(points: any[], bounds: GlobeTileBounds, wrapped: boolean): any[] {
  const cached = globePointCache.get(points);
  if (cached?.bounds === bounds && cached.wrapped === wrapped) {
    return cached.points;
  }
  const {west, north, east, south} = bounds;
  // Treat rounding differences between the tile bounds and decoded coordinates as ties.
  // Move both sides by the same amount so adjacent tiles still share one boundary.
  const epsilon = 1e-12; // degrees
  // The last row has no southern neighbor. Only the GeoJSON tiler guarantees
  // a western copy of a point at +180 degrees.
  const includeEast = east === 180 && !wrapped;
  const includeSouth = Math.abs(south - southLimit) <= epsilon;
  const owned = points.filter(point => {
    const [lng, lat] = point.position ?? point.geometry.coordinates;
    return (
      lng >= west - epsilon &&
      (includeEast ? lng <= east + epsilon : lng < east - epsilon) &&
      lat <= north + epsilon &&
      (includeSouth ? lat >= south - epsilon : lat > south + epsilon)
    );
  });
  const result = owned.length === points.length ? points : owned;
  globePointCache.set(points, {bounds, wrapped, points: result});
  return result;
}

/**
 * Draws the circles of a `circle` style layer, one for each point of its features and for each vertex
 * of their lines and polygons, as in MapLibre (see `getVerticesInTile`). The paint is MapLibre's
 * too: the stroke is drawn outside `circle-radius`. Under pitch, circles shrink with distance
 * for the default `circle-pitch-scale` of `map`, and keep their size in screen pixels for
 * `viewport`. `circle-pitch-alignment: map` lays the circles on the map or on the globe.
 * `circle-translate` moves the circles on the ground, as in MapLibre, turned with the map, or with
 * the viewport for a `circle-translate-anchor` of `viewport`.
 */
export function createCircleSubLayer({
  baseProps,
  id,
  styleLayer,
  features,
  tileFeatures = features,
  isGlobe = false,
  globeBounds,
  wrapped = false,
  zoom,
  featureState,
  styleProps,
  translate = null,
  hiddenOnTerrainBy = 'none',
  depthTested,
  getParameters
}: {
  baseProps: any;
  id: string;
  styleLayer: BasemapStyleLayer;
  features: any[];
  /** The content of the tile that `features` are from (see `getVerticesInTile`). */
  tileFeatures?: object;
  isGlobe?: boolean;
  globeBounds?: GlobeTileBounds;
  wrapped?: boolean;
  zoom: number;
  /** The feature states the style layer's paint reads, if it reads any. */
  featureState?: FeatureStateLookup;
  /** Extra sublayer props, which replace those of the style: paint accessors, columns or parameters. */
  styleProps?: Record<string, unknown>;
  /** `circle-translate` and its anchor, when the layer sets them, as `FillTranslateExtension` takes them. */
  translate?: FillTranslateExtensionProps | null;
  /** Whether an object that was drawn before the layer, such as a mountain, can hide the circles. */
  depthTested: boolean;
  /** Returns the deck.gl parameters of a layer that such an object can hide, or not. */
  getParameters: (depthTested: boolean) => {depthCompare?: string};
} & CircleTerrainProps) {
  const expanded = getPointFeatures(features, tileFeatures);
  const points = globeBounds ? getGlobePoints(expanded, globeBounds, wrapped) : expanded;
  if (points.length === 0) {
    return null;
  }
  const hasPaintOverrides = CIRCLE_PAINT_OVERRIDES.some(name => styleProps?.[name] != null);
  const zoomPaint =
    hasPaintOverrides ? null : getCircleZoomPaint(styleLayer, zoom, featureState);
  /** Evaluates a circle paint attribute at the lower endpoint. */
  const accessor = <T>(property: PaintProperty<T>) =>
    getStyleAccessor(styleLayer, property.names, zoom, property.combine, featureState);
  // The scatterplot shader adds the other half of the stroke to put the full stroke outside
  // the circle. With continuous paint the first half is also added in the shader.
  const radius = zoomPaint
    ? accessor(CIRCLE_RADIUS)
    : accessor({
        names: [...CIRCLE_RADIUS.names, ...CIRCLE_STROKE_WIDTH.names],
        combine: ([r, w]) => CIRCLE_RADIUS.combine([r]) + CIRCLE_STROKE_WIDTH.combine([w]) / 2
      });
  const lineWidth = accessor(CIRCLE_STROKE_WIDTH);
  const fillColor = accessor(CIRCLE_FILL_COLOR);
  const lineColor = accessor(CIRCLE_STROKE_COLOR);
  const hasBlur = styleLayer.paint?.['circle-blur'] !== undefined;
  const blur = getStyleAccessor(
    styleLayer,
    ['circle-blur'],
    zoom,
    ([value]) => Math.max(0, Number(value ?? DEFAULT_BLUR) || 0),
    featureState
  );
  const nextSize = zoomPaint && getCircleSizeAndBlur(zoomPaint.size, hasBlur ? blur : null);
  const alignment = getStyleAccessor(styleLayer, ['circle-pitch-alignment'], zoom, ([v]) => v);
  const pitchScale = getStyleAccessor(styleLayer, ['circle-pitch-scale'], zoom, ([v]) => v);
  const billboard = (styleProps?.billboard as boolean | undefined) ?? alignment.value !== 'map';
  const isOnGlobe = isGlobe && !billboard;
  // Back-face culling hides the circles on the ground past the horizon.
  const parameters = getParameters(depthTested);
  const {depthCompare} = (styleProps?.parameters as typeof parameters | undefined) ?? parameters;

  return new ZoomPaintScatterplotLayer({
    ...baseProps,
    id,
    data: getPickableRows(sortFeaturesByKey(points, styleLayer, 'circle-sort-key', zoom)),
    // The columns of an application have the order of the rows of a tile.
    sortKey: Object.values(styleProps ?? {}).some(isColumn)
      ? null
      : getFeatureSortKey(styleLayer, 'circle-sort-key', zoom),
    getPosition: getCirclePosition,
    getRadius: radius.value,
    getLineWidth: lineWidth.value,
    getFillColor: fillColor.value,
    getLineColor: lineColor.value,
    circleZoomPaint: zoomPaint?.evaluate ?? null,
    ...(nextSize ? {getNextCircleSize: nextSize.value} : {}),
    ...(zoomPaint?.fill ? {getNextCircleFillColor: zoomPaint.fill.value} : {}),
    ...(zoomPaint?.line ? {getNextCircleLineColor: zoomPaint.line.value} : {}),
    extensions: [
      ...(baseProps.extensions || []),
      ...(translate ? [CIRCLE_TRANSLATE_EXTENSION] : []),
      ...(pitchScale.value === 'viewport'
        ? [
            translate
              ? CIRCLE_PITCH_SCALE_VIEWPORT_TRANSLATED_EXTENSION
              : CIRCLE_PITCH_SCALE_VIEWPORT_EXTENSION
          ]
        : [])
    ],
    hasBlur,
    ...(hasBlur && !zoomPaint ? {getBlur: blur.value} : {}),
    ...translate,
    billboard,
    // The middle of a circle that follows the sphere is a little below the ground, which hides it in a
    // depth test. So a circle with this test stays flat, in front of the ground.
    followsGlobe: isOnGlobe && depthCompare === 'always',
    hiddenOnTerrainBy,
    stroked: styleLayer.paint?.['circle-stroke-width'] !== undefined &&
      (lineWidth.value !== 0 || Boolean(zoomPaint?.widthChangesWithZoom)),
    updateTriggers: {
      getRadius: radius.updateTrigger,
      getLineWidth: lineWidth.updateTrigger,
      getFillColor: fillColor.updateTrigger,
      getLineColor: lineColor.updateTrigger,
      getNextCircleSize: nextSize?.updateTrigger,
      getNextCircleFillColor: zoomPaint?.fill?.updateTrigger,
      getNextCircleLineColor: zoomPaint?.line?.updateTrigger,
      getBlur: hasBlur && !zoomPaint ? blur.updateTrigger : undefined
    },
    radiusUnits: 'pixels',
    lineWidthUnits: 'pixels',
    radiusMinPixels: 0,
    lineWidthMinPixels: 0,
    filled: true,
    // For the padding of half a pixel around the circle, which covers each sample of the pixels at
    // its edge. `circleEdgePlugin` draws the edge.
    antialiasing: true,
    parameters
  });
}
