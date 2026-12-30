// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {picking, project32} from '@deck.gl/core';
import type {Layer, UpdateParameters} from '@deck.gl/core';
import {CollisionFilterExtension} from '@deck.gl/extensions';
import {Geometry} from '@luma.gl/engine';
import type {Model} from '@luma.gl/engine';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {fillTranslateModule, hasSymbolTranslate} from './fill-style-extensions';
import {getVertexInputName} from './shader-injection-plugin';
import {SymbolAlignmentExtension} from './symbol-alignment-extension';
import {hasSymbolPerspective, SYMBOL_DISTANCE_SCALE} from './symbol-perspective-extension';

/** The attribute of `LabelCharactersLayer` with the places of the glyphs along the lines. */
const GLYPH_ATTRIBUTE = 'instanceLineGlyphs';

/**
 * The corners of a glyph, x right and y down. The four corners are not in one plane on a sphere, so
 * the two triangles between them decide how the glyph looks. They have the top right and the bottom
 * left corner in common, as in MapLibre GL JS. In deck.gl's layers they have the other two.
 */
const GLYPH_CORNERS = new Float32Array([1, 1, 1, -1, -1, 1, -1, -1]);

/**
 * The sine of the most northern latitude of a label, 89.4 degrees: a Web Mercator map has no pole.
 * `*-translate` can move a label to a pole of the globe.
 */
const MAX_LATITUDE_SINE = 0.99995;

/** The most parts that `getGlobePath` divides a segment into. */
const MAX_SEGMENT_PARTS = 256;

/** The sine of the latitude of a common-space position on a globe, at most `MAX_LATITUDE_SINE`. */
export function getLatitudeSine(z: number, radius: number): number {
  return Math.max(-MAX_LATITUDE_SINE, Math.min(MAX_LATITUDE_SINE, z / radius));
}

/**
 * The zoom of a Web Mercator map that has the scale of a globe at a common-space position. `scale` is
 * that of the viewport.
 */
export function getGlobePlaneZoom([x, y, z]: readonly number[], scale: number): number {
  const sine = getLatitudeSine(z, Math.sqrt(x * x + y * y + z * z));
  return Math.log2(Math.PI * scale * Math.sqrt(1 - sine * sine));
}

/**
 * The common-space position on a globe that is `offset` pixels, x east and y south, from a position
 * on a Web Mercator map at `zoom`.
 *
 * On such a map, `tanh(north)` is the sine of the latitude, so the addition theorem of `tanh` gives
 * the place without an inverse function. The shaders have the same formula.
 */
export function getGlobePlanePoint(
  [x, y, z]: readonly number[],
  offset: readonly [number, number],
  zoom: number
): [number, number, number] {
  // A map is 512 pixels wide at zoom 0, for the 2 pi radians around the globe.
  const radiansPerPixel = (2 * Math.PI) / (512 * 2 ** zoom);
  const north = Math.tanh(-offset[1] * radiansPerPixel);
  const across = Math.sqrt(1 - north * north);
  const cos = Math.cos(offset[0] * radiansPerPixel) * across;
  const sin = Math.sin(offset[0] * radiansPerPixel) * across;
  const squareAcross = x * x + y * y;
  const radius = Math.sqrt(squareAcross + z * z);
  const sine = getLatitudeSine(z, radius);
  const factor = radius / (1 + sine * north);
  // `x` and `y` get the length of the cosine of that latitude: the point stays on the sphere.
  const factorAcross = factor * Math.sqrt((1 - sine * sine) / (squareAcross || 1));
  return [
    (x * cos - y * sin) * factorAcross,
    (y * cos + x * sin) * factorAcross,
    (sine + north) * factor
  ];
}

/**
 * The longest part of a path that is before the horizon of a globe, in common space. The path is on a
 * Web Mercator map at `zoom`, `x, y` pairs in pixels from the common-space position `anchor`.
 */
export function getGlobePath(
  anchor: readonly number[],
  path: readonly number[],
  zoom: number,
  isBeyondHorizon: (x: number, y: number, z: number) => boolean
): number[][] {
  // A straight line of the map is a curve on the globe. At this length, the middle of the curve is
  // not more than 0.25 pixels from the straight line between its ends.
  const step = Math.sqrt((512 * 2 ** zoom) / Math.PI);
  let part: number[][] = [];
  let longest = part;
  for (let i = 0; i < path.length; i += 2) {
    const [x, y] = [path[i], path[i + 1]];
    const [dx, dy] = i > 0 ? [x - path[i - 2], y - path[i - 1]] : [0, 0];
    const count = Math.min(Math.ceil(Math.hypot(dx, dy) / step) || 1, MAX_SEGMENT_PARTS);
    for (let k = count - 1; k >= 0; k--) {
      const point = getGlobePlanePoint(anchor, [x - (dx * k) / count, y - (dy * k) / count], zoom);
      if (isBeyondHorizon(...point)) {
        part = [];
        continue;
      }
      part.push(point);
      if (part.length > longest.length) {
        longest = part;
      }
    }
  }
  return longest;
}

type GlyphShaderOptions = {
  /** Whether the layer has a `SymbolTranslateExtension` that moves the anchor. */
  isTranslated: boolean;
  /** Whether the layer draws glyphs, and not the boxes behind the labels. */
  hasGlyphs: boolean;
  /** What multiplies the places of the glyphs (see `SYMBOL_DISTANCE_SCALE`). */
  distanceScale: string;
  /** Whether the layer has a `CollisionFilterExtension`. */
  hasCollisionFilter: boolean;
};

/**
 * The vertex shader gets the offset of a corner from the anchor of the label, on a Web Mercator map,
 * and draws the corner there on the globe.
 *
 * `getTangents` gives the tangent of half of the angle to the east, and the hyperbolic tangent of half
 * of the angle to the north. The built-in functions of some devices are not exact for small angles,
 * where a fraction is. All terms of `getShift` are small for a small shift, so that the only other
 * error is the rounding of the anchor to 32 bits.
 *
 * Other extensions can change the size of the label, as a `DataFilterExtension` does. `size.z` is 1
 * before them, and tells by how much.
 */
const getGlyphGLSL = ({
  isTranslated,
  hasGlyphs,
  distanceScale,
  hasCollisionFilter
}: GlyphShaderOptions): ShaderPlugin => ({
  name: 'globeLineGlyph',
  module: {
    name: 'globeLineGlyph',
    dependencies: [project32, picking, ...(isTranslated ? [fillTranslateModule.module!] : [])],
    vs: /* glsl */ `
vec2 globeLineGlyph_place = vec2(0.0);
float globeLineGlyph_scale = 1.0;

vec2 globeLineGlyph_getTangents(vec2 angles) {
  vec2 halves = 0.5 * angles;
  vec2 squares = halves * halves * vec2(-1.0, 1.0);
  vec2 small = halves * (105.0 + 10.0 * squares) / (105.0 + squares * (45.0 + squares));
  vec2 large = vec2(tan(halves.x), tanh(clamp(halves.y, -9.0, 9.0)));
  return mix(large, small, lessThan(abs(halves), vec2(1.0)));
}

// The shift of a corner on a globe with a radius of 1, from the anchor, whose up is up.
vec3 globeLineGlyph_getShift(vec3 up, vec2 tangents) {
  vec2 squares = tangents * tangents;
  vec3 factors = 2.0 / ((1.0 + squares.x) * (1.0 + squares.y)) * vec3(
    -squares.x - squares.y,
    tangents.x * (1.0 - squares.y),
    tangents.y * (1.0 + squares.x)
  );
  float rise = up.z * factors.z;
  return vec3(
    (factors.x - rise) * up.xy + factors.y * vec2(-up.y, up.x),
    factors.z * dot(up.xy, up.xy)
  ) / (1.0 + rise);
}

// How far a point is before the horizon, from -2 to 1. It is less than 0 behind the horizon.
float globeLineGlyph_getVisibility(vec3 normal, float radius) {
  mat4 m = project.viewProjectionMatrix;
  vec3 wRow = vec3(m[0][3], m[1][3], m[2][3]);
  if (dot(wRow, wRow) == 0.0) {
    // Parallel rays: the depth grows away from the viewer.
    return -dot(normal, normalize(vec3(m[0][2], m[1][2], m[2][2])));
  }
  return (dot(normal, project.cameraPosition) - radius) / length(project.cameraPosition);
}

void globeLineGlyph_draw(inout vec3 size, float distanceScale, bool isCollisionPass) {
  // The label placement hides a label behind the far plane.
  if (project.projectionMode != PROJECTION_MODE_GLOBE || gl_Position.z > gl_Position.w) {
    return;
  }
  vec3 anchor = ${isTranslated ? 'fillTranslate_getPosition(geometry.position)' : 'geometry.position'}.xyz;
  float radius = length(anchor);
  vec3 up = anchor / radius;
  // A Web Mercator map has no pole.
  up.z = clamp(up.z, -${MAX_LATITUDE_SINE}, ${MAX_LATITUDE_SINE});
  float cosine = sqrt(1.0 - up.z * up.z);
  up.xy *= cosine / max(length(up.xy), 1e-6);
  // The angle on that map for a pixel on the globe at the anchor.
  float angle = 1.0 / (project.scale * radius * cosine);
  vec2 place = globeLineGlyph_place * distanceScale * size.z;
  vec2 corner = size.xy - place;
  size = vec3(0.0);
  // As in MapLibre GL JS, a glyph has its size at its own latitude.
  float north = globeLineGlyph_getTangents(place * angle).y;
  corner *= globeLineGlyph_scale *
    (1.0 + north * (north + 2.0 * up.z)) / max(1.0 - north * north, 1e-6);
  vec3 shift = globeLineGlyph_getShift(up, globeLineGlyph_getTangents((place + corner) * angle));
  // The depth only clips what is behind the horizon: labels do not read the depth buffer.
  float depth = 1.0 - globeLineGlyph_getVisibility(up + shift, radius);
  if (isCollisionPass) {
    // The depth is the priority of the label, which is hidden with its anchor.
    bool isHidden = globeLineGlyph_getVisibility(up, radius) < 0.0;
    depth = isHidden ? 2.0 : gl_Position.z / gl_Position.w;
  }
  gl_Position += project.viewProjectionMatrix * vec4(shift * radius, 0.0);
  // A depth pick finds the place on the globe or on its terrain.
  picking_setPickingAttribute(gl_Position.z / gl_Position.w);
  gl_Position.z = depth * gl_Position.w;
}
`
  },
  injections: [
    // A label can be visible while its anchor is behind the horizon, and it is not a billboard, which
    // deck.gl moves to the viewer.
    {
      stage: 'vertex',
      target: '#decl',
      glsl: /* glsl */ `
#define project_globe_is_occluded(position) false
#define project_globe_billboard_clipspace(clipPosition, position) (clipPosition)
`
    },
    ...(hasGlyphs
      ? [
          {
            stage: 'vertex' as const,
            target: '#main-start' as const,
            glsl: /* glsl */ `
  if (${GLYPH_ATTRIBUTE}.w > 0.0) {
    globeLineGlyph_place = vec2(${GLYPH_ATTRIBUTE}.x, -${GLYPH_ATTRIBUTE}.y);
    globeLineGlyph_scale = ${GLYPH_ATTRIBUTE}.w;
  }
`
          }
        ]
      : []),
    {stage: 'vertex', target: 'DECKGL_FILTER_SIZE', order: -2, glsl: 'size.z = 1.0;'},
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the size that a `SymbolPerspectiveExtension` gives. The position hook ran before:
      // `*-translate` and a terrain have moved the anchor.
      order: 2,
      glsl: `globeLineGlyph_draw(size, ${distanceScale}, ${
        hasCollisionFilter ? 'collision.sort' : 'false'
      });`
    }
  ]
});

/** The WGSL of `getGlyphGLSL`. `input`: the name of the input of the vertex shader. */
const getGlyphWGSL = (
  {isTranslated, hasGlyphs, distanceScale, hasCollisionFilter}: GlyphShaderOptions,
  input: string
): ShaderPlugin => ({
  name: 'globeLineGlyph',
  module: {
    name: 'globeLineGlyph',
    source: /* wgsl */ `
var<private> globeLineGlyph_place: vec2<f32>;
var<private> globeLineGlyph_scale: f32 = 1.0;
var<private> globeLineGlyph_size: vec3<f32>;

fn globeLineGlyph_getTangents(angles: vec2<f32>) -> vec2<f32> {
  let halves = 0.5 * angles;
  let squares = halves * halves * vec2<f32>(-1.0, 1.0);
  let small = halves * (105.0 + 10.0 * squares) / (105.0 + squares * (45.0 + squares));
  let large = vec2<f32>(tan(halves.x), tanh(clamp(halves.y, -9.0, 9.0)));
  return select(large, small, abs(halves) < vec2<f32>(1.0));
}

// The shift of a corner on a globe with a radius of 1, from the anchor, whose up is up.
fn globeLineGlyph_getShift(up: vec3<f32>, tangents: vec2<f32>) -> vec3<f32> {
  let squares = tangents * tangents;
  let factors = 2.0 / ((1.0 + squares.x) * (1.0 + squares.y)) * vec3<f32>(
    -squares.x - squares.y,
    tangents.x * (1.0 - squares.y),
    tangents.y * (1.0 + squares.x)
  );
  let rise = up.z * factors.z;
  return vec3<f32>(
    (factors.x - rise) * up.xy + factors.y * vec2<f32>(-up.y, up.x),
    factors.z * dot(up.xy, up.xy)
  ) / (1.0 + rise);
}

// How far a point is before the horizon, from -2 to 1. It is less than 0 behind the horizon.
fn globeLineGlyph_getVisibility(normal: vec3<f32>, radius: f32) -> f32 {
  let m = project.viewProjectionMatrix;
  let wRow = vec3<f32>(m[0][3], m[1][3], m[2][3]);
  if (dot(wRow, wRow) == 0.0) {
    // Parallel rays: the depth grows away from the viewer.
    return -dot(normal, normalize(vec3<f32>(m[0][2], m[1][2], m[2][2])));
  }
  return (dot(normal, project.cameraPosition) - radius) / length(project.cameraPosition);
}
`
  },
  injections: [
    ...(hasGlyphs
      ? [
          {
            stage: 'vertex' as const,
            target: '#main-start' as const,
            wgsl: /* wgsl */ `
  if (${input}.${GLYPH_ATTRIBUTE}.w > 0.0) {
    globeLineGlyph_place = vec2<f32>(${input}.${GLYPH_ATTRIBUTE}.x, -${input}.${GLYPH_ATTRIBUTE}.y);
    globeLineGlyph_scale = ${input}.${GLYPH_ATTRIBUTE}.w;
  }
`
          }
        ]
      : []),
    {stage: 'vertex', target: 'DECKGL_FILTER_SIZE', order: -2, wgsl: '(*size).z = 1.0;'},
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_SIZE',
      // After the size that a `SymbolPerspectiveExtension` gives.
      order: 2,
      wgsl: /* wgsl */ `
  // The position hook runs later, and draws the vertex around the anchor.
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    globeLineGlyph_size = *size;
    *size = vec3<f32>(0.0);
  }
`
    },
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // After `*-translate` and a terrain have moved the anchor.
      order: 1,
      wgsl: /* wgsl */ `
  // The label placement hides a label behind the far plane.
  if (project.projectionMode == PROJECTION_MODE_GLOBE && (*position).z <= (*position).w) {
    let anchor = ${isTranslated ? 'fillTranslate_getPosition(geometry.position)' : 'geometry.position'}.xyz;
    let radius = length(anchor);
    // A Web Mercator map has no pole.
    let sine = clamp(anchor.z / radius, -${MAX_LATITUDE_SINE}, ${MAX_LATITUDE_SINE});
    let cosine = sqrt(1.0 - sine * sine);
    let up = vec3<f32>(anchor.xy * cosine / max(length(anchor.xy), 1e-6 * radius), sine);
    // The angle on that map for a pixel on the globe at the anchor.
    let angle = 1.0 / (project.scale * radius * cosine);
    let place = globeLineGlyph_place * ${distanceScale} * globeLineGlyph_size.z;
    // As in MapLibre GL JS, a glyph has its size at its own latitude.
    let north = globeLineGlyph_getTangents(place * angle).y;
    let corner = (globeLineGlyph_size.xy - place) * globeLineGlyph_scale *
      (1.0 + north * (north + 2.0 * up.z)) / max(1.0 - north * north, 1e-6);
    let shift = globeLineGlyph_getShift(up, globeLineGlyph_getTangents((place + corner) * angle));
    let offset = project.viewProjectionMatrix * vec4<f32>(shift * radius, 0.0);
    let clip = *position + offset;
    // The depth only clips what is behind the horizon: labels do not read the depth buffer.
    var depth = 1.0 - globeLineGlyph_getVisibility(up + shift, radius);
    if (picking.isAttribute > 0.5 && depth <= 1.0) {
      // A depth pick finds the place on the globe or on its terrain. deck.gl moves the anchor of a
      // billboard to the viewer.
      let ground = project_common_position_to_clipspace(vec4<f32>(anchor, 1.0));
      let billboard = project_globe_billboard_clipspace(ground, anchor);
      depth = ((*position).z - billboard.z + ground.z + 0.5 * (offset.z + offset.w)) / clip.w;
    }
    ${
      hasCollisionFilter
        ? `if (collision.sort != 0) {
      // The depth is the priority of the label, which is hidden with its anchor.
      let isHidden = globeLineGlyph_getVisibility(up, radius) < 0.0;
      depth = select((*position).z / (*position).w, 2.0, isHidden);
    }`
        : ''
    }
    *position = vec4<f32>(clip.xy, depth * clip.w, clip.w);
  }
`
    }
  ]
});

/**
 * Draws labels along lines on the sphere of a globe, as MapLibre GL JS draws text with
 * `text-pitch-alignment: map`. A text layer places and turns each glyph on a Web Mercator map (see
 * `LineGlyphPlacement`). The vertex shader takes the corners of the glyph to the globe, at every frame
 * without updating any attribute. What is behind the horizon is not visible, whichever side the anchor
 * of the label is on.
 */
export class GlobeLineGlyphExtension extends SymbolAlignmentExtension {
  static extensionName = 'GlobeLineGlyphExtension';

  constructor() {
    super({rotation: 'map', pitch: 'map'});
  }

  getShaders(this: Layer) {
    const options = {
      isTranslated: hasSymbolTranslate(this),
      hasGlyphs: Boolean(this.getAttributeManager()?.attributes[GLYPH_ATTRIBUTE]),
      distanceScale: hasSymbolPerspective(this) ? SYMBOL_DISTANCE_SCALE : '1.0',
      hasCollisionFilter: this.props.extensions.some(
        extension => extension instanceof CollisionFilterExtension
      )
    };
    return {
      plugins: [
        this.context.device.type === 'webgpu'
          ? getGlyphWGSL(options, getVertexInputName(this))
          : getGlyphGLSL(options)
      ]
    };
  }

  updateState(this: Layer, {changeFlags}: UpdateParameters<Layer>) {
    // The layer has new models.
    if (changeFlags.extensionsChanged && this.getAttributeManager()?.attributes[GLYPH_ATTRIBUTE]) {
      for (const model of this.getModels()) {
        const attributes = {positions: {size: 2, value: GLYPH_CORNERS}};
        (model as Model).setGeometry(new Geometry({topology: 'triangle-strip', attributes}));
      }
    }
  }

  draw() {}
}

/** Whether a `GlobeLineGlyphExtension` draws the labels of a layer on the sphere of a globe. */
export function hasGlobeLineGlyphs(layer: Layer): boolean {
  return layer.props.extensions.some(extension => extension instanceof GlobeLineGlyphExtension);
}
