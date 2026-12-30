// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {
  AttributeManager,
  type Attribute,
  type Layer,
  type UpdateParameters,
  type Viewport
} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import {getPathSubdivisionStep, shouldSkipDrapedGeometry} from './draped-geometry';
import {recordOwnAttributes, updateExtensionState} from './extension-state';
import {getLayerViewport, keepLayerViewport} from './terrain-cover';
import {Model} from '@luma.gl/engine';
import type {ShaderModule, ShaderPlugin} from '@luma.gl/shaders';

// Each segment of a path is drawn on its own as an aliased line, one device pixel across, as
// `gl.LINES` draws it on a canvas without multisampling. The OpenGL ES 3.0 specification, section
// 3.5.1, defines its pixels by "diamond exit": a pixel is drawn when the segment leaves the
// diamond |x - xc| + |y - yc| < 1/2 around the pixel's center (xc, yc), with the segment's ends
// moved by -(e, e^2) for a very small e so that none lies on a diamond's edge. So a segment does not
// draw the pixel that its end is in: the next segment does. And a line draws one pixel in each row or
// column it crosses along the screen axis it crosses most steeply (its major axis). Before this, a GPU
// moves the ends to a grid of 1/256 pixel (section 3.4.1 of the Direct3D 11.3 specification; Metal does
// the same).
//
// A line primitive draws other pixels on a multisampled canvas, as deck.gl's is by default: a
// rectangle one pixel across, which spreads over two rows of pixels (section 3.5.4). So each
// segment is drawn as a strip of two triangles that covers the four samples of every pixel the line can
// draw, about a pixel to each side of the segment along its minor axis and past its ends along its
// major axis, and the fragment shader keeps the pixels whose diamond the segment exits.
//
// The strips are drawn in one draw call without instancing, as MapLibre draws its outlines: each
// segment has four vertices of its own, which carry both of its ends, and six indices. A software
// renderer such as SwiftShader runs an instanced draw about one instance at a time, which made the
// `PathLayer` outline, one instance per segment, the costliest draw of a map.
//
// Each strip winds counterclockwise on the screen, whichever way its segment runs, so that the
// back-face culling of a globe keeps it. On the far side of a globe, where the fill's own triangles
// face away from the camera and are culled, the strip winds clockwise and is culled too. A segment
// is on the far side when the ground under its midpoint faces away from the camera, as in the
// horizon test of MapLibre GL JS's globe: with a perspective camera at C, a point of the sphere
// of radius R with unit normal n faces it when dot(n, C) >= R.
//
// MapLibre GL JS's outline shader also fades each pixel with its distance d from the line, in
// pixels, to an opacity of 1 - smoothstep(0, 1, d): so does this one. MapLibre measures d from the
// place on the line that the GPU interpolates for the pixel. In the specification, and in SwiftShader,
// this is the nearest place, as here. An Apple GPU takes the place in the same column of pixels, or in the
// same row where the line is steep: it draws MapLibre's outlines a little lighter. In a pitched view,
// MapLibre's place also has the perspective of the ends, so that its outlines fade out between the ends of
// a long edge. This layer does not.
//
// The strip of a segment on the ground of a map lies on the ground too: each pixel has the depth of the
// ground at its center, as the pixels of the fill have. In a pitched view the ground is nearer to the
// camera half a pixel below the line, so with the depth of the line, a layer on the ground that writes
// its depth would hide a part of the outline. The strip of another segment has the depths of its line,
// from end to end.
//
// Positions are measured in device pixels of the viewport, from its lower left corner: pixel
// centers are at half-integers.

/**
 * The vertices of a strip are not at the ends of their segment: they reach a pixel past them, and stay in
 * front of the camera. The strip has the perspective, 1 / w, of the ends. A varying that has the value of
 * its end at each vertex, as those of the extensions, is then up to a pixel from its place on the line.
 *
 * For the exact place, a vertex sends a varying times a perspective, and this perspective: in the fragment
 * shader, their quotient is the varying. The vertex shader sets the values for two kinds of varyings.
 * Where `own` is the value at the vertex's own end, and `other` that at the other end, send:
 *
 * - for one that follows the line, `own * fillOutline_perspective + (own - other) * fillOutline_step`, and
 *   `fillOutline_perspective`;
 * - for the position in common space, `own * fillOutline_positionPerspective + fillOutline_positionOffset`,
 *   and `fillOutline_positionPerspective`. On the ground of a map, a pixel has the position of its center.
 *   Elsewhere, it has a position between the ends: in the pixel past an end, the line can already be
 *   behind the horizon.
 */
const fillOutlineModule: ShaderModule = {
  name: 'fillOutline',
  vs: `
float fillOutline_perspective;
float fillOutline_step;
float fillOutline_positionPerspective;
vec2 fillOutline_positionOffset;
// Whether a terrain moved the ends from the ground.
bool fillOutline_isRaised = false;
`,
  source: `
var<private> fillOutline_perspective: f32;
var<private> fillOutline_step: f32;
var<private> fillOutline_positionPerspective: f32;
var<private> fillOutline_positionOffset: vec2<f32>;
var<private> fillOutline_isRaised: bool;
`
};

/**
 * Places the coordinates `name`, a `vec2` that an extension sets in the position hook, on the strips
 * of `FillOutlineLayer`. The position hook runs for the segment's other end first, then for the
 * vertex's own end; the color hook follows both. The plugin sends the coordinates to the fragment
 * shader itself: `name` must be a variable of each shader, not one between the stages.
 */
export function createOutlineCoordinatesPlugin(name: string): ShaderPlugin {
  const own = `${name}Own`;
  const other = `${name}Other`;
  const onLine = `${name}OnLine`;
  const keep = `
  ${other} = ${own};
  ${own} = ${name};
`;
  const getOnLine = (vec3: string) => `
  ${onLine} = ${vec3}(
    ${own} * fillOutline_perspective + (${own} - ${other}) * fillOutline_step,
    fillOutline_perspective
  );
`;
  const divide = `
  ${name} = ${onLine}.xy / ${onLine}.z;
`;
  return {
    name: `${name}Outline`,
    module: {
      name: `${name}Outline`,
      vs: `vec2 ${own};\nvec2 ${other};\n`,
      source: `var<private> ${own}: vec2<f32>;\nvar<private> ${other}: vec2<f32>;\n`
    },
    interStageVariables: {[onLine]: {type: 'vec3<f32>'}},
    injections: [
      // After the extensions, which set the coordinates at order 3 at the latest.
      {stage: 'vertex', target: 'DECKGL_FILTER_GL_POSITION', order: 4, glsl: keep, wgsl: keep},
      {stage: 'vertex', target: 'DECKGL_FILTER_COLOR', glsl: getOnLine('vec3')},
      {stage: 'vertex', target: 'DECKGL_FILTER_PATH_COLOR_VERTEX', wgsl: getOnLine('vec3<f32>')},
      // Before the extensions read the coordinates.
      {stage: 'fragment', target: '#main-start', order: -200, glsl: divide, wgsl: divide}
    ]
  };
}

/** The variable of `ClipExtension` that cuts a layer at the edges of its tile. */
const CLIP_COORDINATES = 'clip_commonPosition';
const getClipPosition = (vec3: string) => `
  fillOutline_clipPosition = ${vec3}(
    ${CLIP_COORDINATES} * fillOutline_positionPerspective + fillOutline_positionOffset,
    fillOutline_positionPerspective
  );
`;
const DIVIDE_CLIP_POSITION = `
  ${CLIP_COORDINATES} = fillOutline_clipPosition.xy / fillOutline_clipPosition.z;
`;

/**
 * Cuts the strips on the ground of a map at the edges of a tile by the place of each pixel's center, as
 * the stencil of MapLibre GL JS does. So each pixel belongs to one tile, and a pixel at a vertex next to
 * the edge draws. The plugin sends the coordinates to the fragment shader itself, in place of the plugin
 * of `ClipExtension`.
 */
const clipCoordinatesPlugin: ShaderPlugin = {
  name: 'fillOutlineClip',
  module: {
    name: 'fillOutlineClip',
    vs: `vec2 ${CLIP_COORDINATES};\n`,
    fs: `vec2 ${CLIP_COORDINATES};\n`,
    source: `var<private> ${CLIP_COORDINATES}: vec2<f32>;\n`
  },
  interStageVariables: {fillOutline_clipPosition: {type: 'vec3<f32>'}},
  injections: [
    {stage: 'vertex', target: 'DECKGL_FILTER_COLOR', glsl: getClipPosition('vec3')},
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_PATH_COLOR_VERTEX',
      wgsl: getClipPosition('vec3<f32>')
    },
    // Before the first test of the coordinates.
    {
      stage: 'fragment',
      target: '#main-start',
      order: -200,
      glsl: DIVIDE_CLIP_POSITION,
      wgsl: DIVIDE_CLIP_POSITION
    }
  ]
};

const RANGE_CLIP_VERTEX = `
  fillOutline_clipPosition =
    ${CLIP_COORDINATES} * fillOutline_positionPerspective + fillOutline_positionOffset.xyxy;
  fillOutline_clipPerspective = fillOutline_positionPerspective;
`;

/**
 * The same for `pathRangeClip` on WebGPU. There, the coordinates of the outlines of several tiles are
 * two places: the one in the tile and the one on the map. A hidden path has a place outside every tile.
 */
const rangeClipCoordinatesPlugin: ShaderPlugin = {
  name: 'fillOutlineRangeClip',
  module: {
    name: 'fillOutlineRangeClip',
    source: `var<private> ${CLIP_COORDINATES}: vec4<f32>;\n`
  },
  interStageVariables: {
    fillOutline_clipPosition: {type: 'vec4<f32>'},
    fillOutline_clipPerspective: {type: 'f32'}
  },
  injections: [
    {stage: 'vertex', target: 'DECKGL_FILTER_PATH_COLOR_VERTEX', wgsl: RANGE_CLIP_VERTEX},
    {
      stage: 'fragment',
      target: '#main-start',
      order: -200,
      wgsl: `\n  ${CLIP_COORDINATES} = fillOutline_clipPosition / fillOutline_clipPerspective;\n`
    }
  ]
};

const FIND_RAISED = `  fillOutline_isRaised = terrain.mode == TERRAIN_MODE_USE_HEIGHT_MAP;\n`;

/** Finds the outlines that `TerrainExtension` moves to the height of a terrain (`terrainDrawMode: 'offset'`). */
const terrainHeightPlugin: ShaderPlugin = {
  name: 'fillOutlineTerrain',
  injections: [
    {stage: 'vertex', target: 'DECKGL_FILTER_GL_POSITION', glsl: FIND_RAISED, wgsl: FIND_RAISED}
  ]
};

/** The plugins of the extensions of a layer, as the strips need them. */
function getOutlinePlugins(plugins: ShaderPlugin[], isWGSL: boolean): ShaderPlugin[] {
  return plugins.flatMap(plugin => {
    const {
      [CLIP_COORDINATES]: clipCoordinates,
      mask_texCoords: maskCoordinates,
      ...interStageVariables
    } = plugin.interStageVariables ?? {};
    if (clipCoordinates) {
      const hasTwoPlaces = clipCoordinates.type === 'vec4<f32>';
      return [
        {...plugin, interStageVariables},
        hasTwoPlaces ? rangeClipCoordinatesPlugin : clipCoordinatesPlugin
      ];
    }
    if (maskCoordinates && isWGSL) {
      // Only the GLSL of `MaskExtension` uses them, and WebGPU guarantees 16 locations between the stages.
      return [{...plugin, interStageVariables}];
    }
    return plugin.name === 'terrain' ? [plugin, terrainHeightPlugin] : [plugin];
  });
}

/**
 * The vertex shader. The four vertices of a segment are, by their index modulo 4: its start below
 * and above the segment along the minor axis, then its end below and above.
 */
const outlineVS = (tiled: boolean) => /* glsl */ `\
#version 300 es
#define SHADER_NAME fill-outline-layer-vertex-shader

in vec3 outlineStartPositions;
in vec3 outlineEndPositions;
in vec3 outlineStartPositions64Low;
in vec3 outlineEndPositions64Low;
in float instanceStrokeWidths;
in vec4 instanceColors;
in float rowIndexes;

out vec4 vColor;
// The vertex's position in device pixels, times its clip w, and its clip w: their ratio is
// interpolated linearly in screen space.
out vec3 vPixel;
// The segment's start and end in device pixels, on the grid of the GPU.
flat out vec4 vEnds;

const float EPSILON = 0.001;
// The steps in a pixel of the grid that the GPU moves the vertices of a line to.
const float FILL_OUTLINE_GRID = 256.0;
// The reach of the strip past the segment, in pixels, along each axis: a pixel the line draws has
// its center within half a pixel of the segment, and its four samples within another half.
const float FILL_OUTLINE_REACH = 1.05;

/** A position in clip space, as the layer's extensions move it. Sets \`geometry.position\`. */
vec4 fillOutline_getClipPosition(vec3 position, vec3 position64Low) {
  geometry.worldPosition = position;
  vec3 tileOffset = ${tiled ? 'vec3(instancePathTile.yz, 0.0)' : 'vec3(0.0)'};
  // Project once: each inlined \`project_position\` copy costs link time on mobile GPUs.
  vec3 commonPosition = project_position(position, position64Low);
  // Use the same projection as an ordinary tile for a zero offset: add no offset. On Metal,
  // a variable zero offset can move an outline across a tile edge at pitch.
  if (!all(equal(tileOffset, vec3(0.0)))) {
    // The offset is east-north-up. On a globe, rotate it onto the surface.
    mat3 rotation;
    commonPosition += project_needs_rotation(commonPosition, rotation) ? rotation * tileOffset : tileOffset;
  }
  geometry.position = vec4(commonPosition, 1.0);
  vec4 clipPosition = project_common_position_to_clipspace(geometry.position);
  DECKGL_FILTER_GL_POSITION(clipPosition, geometry);
  return clipPosition;
}

/** The part of the segment from \`other\` to a point that is in front of the camera, of 1. */
float fillOutline_getVisibleRatio(vec4 position, vec4 other) {
  return position.w < EPSILON ? (EPSILON - other.w) / (position.w - other.w) : 1.0;
}

/** Moves a point behind the camera along the segment to just in front of it. */
vec4 fillOutline_clip(vec4 position, vec4 other) {
  if (position.w < EPSILON) {
    vec4 clipped = other + (position - other) * fillOutline_getVisibleRatio(position, other);
    // Rounding can make the interpolated w zero or negative.
    return vec4(clipped.xyz, EPSILON);
  }
  return position;
}

vec2 fillOutline_toPixels(vec4 clipPosition) {
  return (clipPosition.xy / clipPosition.w * 0.5 + 0.5) * project.viewportSize;
}

bool fillOutline_isGlobe() {
  return project.projectionMode == PROJECTION_MODE_GLOBE || project.projectionMode == PROJECTION_MODE_GLOBE_METER_OFFSETS;
}

/**
 * The step on the ground of a flat map, in common space, from a point to the place that shows \`pixels\`
 * next to it, but without the change of the perspective, 1 / w, on the way.
 */
vec2 fillOutline_getGroundStep(vec4 clipPosition, vec2 pixels) {
  vec2 offset = pixels / project.viewportSize * 2.0 * clipPosition.w;
  // The step x, y solves stepX * x + stepY * y = offset.
  mat4 matrix = project.viewProjectionMatrix;
  vec2 stepX = matrix[0].xy - clipPosition.xy / clipPosition.w * matrix[0].w;
  vec2 stepY = matrix[1].xy - clipPosition.xy / clipPosition.w * matrix[1].w;
  float area = stepX.x * stepY.y - stepX.y * stepY.x;
  // The area is 0 where the camera looks along the ground.
  return area == 0.0 ? vec2(0.0) :
    vec2(offset.x * stepY.y - offset.y * stepY.x, stepX.x * offset.y - stepX.y * offset.x) / area;
}

/** On a globe, whether the ground faces away from the camera where \`fill-translate\` moves a position. */
bool fillOutline_isFarSide(vec3 commonPosition) {
  if (!fillOutline_isGlobe()) {
    return false;
  }
#ifdef FILL_TRANSLATE
  commonPosition = fillTranslate_getPosition(vec4(commonPosition, 1.0)).xyz;
#endif
  vec3 normal = normalize(commonPosition);
  mat4 matrix = project.viewProjectionMatrix;
  vec3 wRow = vec3(matrix[0][3], matrix[1][3], matrix[2][3]);
  // An orthographic camera looks along the direction in which depth grows.
  return dot(wRow, wRow) == 0.0
    ? dot(normal, vec3(matrix[0][2], matrix[1][2], matrix[2][2])) > 0.0
    : dot(normal, project.cameraPosition) < GLOBE_RADIUS;
}

void main() {
  geometry.pickingColor = picking_getPickingColorFromIndex(rowIndexes);
  int corner = gl_VertexID % 4;
  bool isEnd = corner >= 2;
  float side = corner % 2 == 0 ? -1.0 : 1.0;

  // The other end first, so that \`geometry\` holds this vertex's own end for the later hooks.
  // Select the inputs, not the calls: one inlined projection for each end.
  vec4 other = fillOutline_getClipPosition(
    isEnd ? outlineStartPositions : outlineEndPositions,
    isEnd ? outlineStartPositions64Low : outlineEndPositions64Low
  );
  vec3 otherCommon = geometry.position.xyz;
  vec4 own = fillOutline_getClipPosition(
    isEnd ? outlineEndPositions : outlineStartPositions,
    isEnd ? outlineEndPositions64Low : outlineStartPositions64Low
  );
  // Both ends give the same sum, so the four vertices of a strip agree.
  bool isFarSide = fillOutline_isFarSide(geometry.position.xyz + otherCommon);
  // In front of the camera, and between the near and the far plane, at least in part.
  bool isVisible = (own.w >= EPSILON || other.w >= EPSILON) &&
    (own.z >= -own.w || other.z >= -other.w) && (own.z <= own.w || other.z <= other.w);
  float ownRatio = fillOutline_getVisibleRatio(own, other);
  float otherRatio = fillOutline_getVisibleRatio(other, own);
  own = fillOutline_clip(own, other);
  other = fillOutline_clip(other, own);
  vec3 commonStep = geometry.position.xyz - otherCommon;

  float widthPixels = clamp(
    project_size_to_pixel(instanceStrokeWidths * path.widthScale, path.widthUnits),
    path.widthMinPixels, path.widthMaxPixels
  ) / 2.0;
  vec3 size = vec3(project_pixel_size(vec2(widthPixels)), 0.0);
  DECKGL_FILTER_SIZE(size, geometry);

  vec2 ownPixels = fillOutline_toPixels(own);
  vec2 otherPixels = fillOutline_toPixels(other);
  vEnds = isEnd ? vec4(otherPixels, ownPixels) : vec4(ownPixels, otherPixels);
  vEnds = floor(vEnds * FILL_OUTLINE_GRID + 0.5) / FILL_OUTLINE_GRID;
  vec2 delta = vEnds.zw - vEnds.xy;
  bool isXMajor = abs(delta.x) >= abs(delta.y);
  float majorLength = isXMajor ? abs(delta.x) : abs(delta.y);
  // Counterclockwise: the side below a segment that runs in +x is -y, that of one in +y is +x.
  vec2 minorAxis = isXMajor ? vec2(0.0, -sign(delta.x)) : vec2(sign(delta.y), 0.0);
  if (isFarSide) {
    minorAxis = -minorAxis;
  }
  vec2 along = delta / max(majorLength, EPSILON) * FILL_OUTLINE_REACH;
  vec2 offsetPixels = along * (isEnd ? 1.0 : -1.0) + minorAxis * side * FILL_OUTLINE_REACH;

  // The depth, z / w, and the perspective, 1 / w, change linearly on the screen. Above the horizon, the
  // perspective is negative: divide by it in the pixels, which are below, and not here.
  float reachRatio = FILL_OUTLINE_REACH / max(majorLength, EPSILON) * own.w / other.w;
  fillOutline_perspective = 1.0 - (own.w - other.w) / own.w * reachRatio;
  fillOutline_step = ownRatio * otherRatio * reachRatio - (1.0 - ownRatio) * fillOutline_perspective;
  fillOutline_positionPerspective = 1.0;
  fillOutline_positionOffset = vec2(0.0);
  float depthOffset = 0.0;
  bool isOnGround = !fillOutline_isGlobe() && !fillOutline_isRaised && commonStep.z == 0.0 &&
    geometry.position.z + project.commonOrigin.z == 0.0;
  if (isOnGround) {
    vec2 groundStep = fillOutline_getGroundStep(own, offsetPixels);
    vec4 groundClip = project.viewProjectionMatrix * vec4(groundStep, 0.0, 0.0);
    fillOutline_positionPerspective = 1.0 - groundClip.w / own.w;
    fillOutline_positionOffset = groundStep;
    depthOffset = groundClip.z - groundClip.w * own.z / own.w;
  }
  // The end is in front of the camera.
  fillOutline_positionOffset -= commonStep.xy * (1.0 - ownRatio) * fillOutline_positionPerspective;
  gl_Position = own + vec4(offsetPixels / project.viewportSize * 2.0 * own.w, depthOffset, 0.0);
  // The position hook set the depth of the segment's end.
  picking_setPickingAttribute(gl_Position.z / gl_Position.w);
  vPixel = vec3((ownPixels + offsetPixels) * gl_Position.w, gl_Position.w);

  vColor = vec4(instanceColors.rgb, instanceColors.a * layer.opacity);
  DECKGL_FILTER_COLOR(vColor, geometry);

  // Outside the clip volume: a line without width, a segment of no length on screen, or one that is not
  // visible.
  if (size.x <= 0.0 || majorLength == 0.0 || !isVisible) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
  }
}
`;

/** The fragment shader: keeps the pixels whose diamond the segment exits. */
const FILL_OUTLINE_FS = /* glsl */ `\
#version 300 es
#define SHADER_NAME fill-outline-layer-fragment-shader

precision highp float;

in vec4 vColor;
in vec3 vPixel;
flat in vec4 vEnds;

out vec4 fragColor;

// The -(e, e^2) of the specification matters only where an end or the line is exactly on the edge of a
// diamond: it selects the pixel on one side. A 32-bit position cannot hold so small a step. So this
// larger one changes the distance from the pixel, to the same side. It is much smaller than a step of
// the grid of the ends, and larger than the rounding of the distance.
const float FILL_OUTLINE_NUDGE = 1.0 / 16384.0;

/** The diamond (L1) distance from the pixel center, at the origin, to an end of a segment. */
float fillOutline_getEndDistance(vec2 end) {
  return abs(end.x - FILL_OUTLINE_NUDGE) + abs(end.y);
}

/** The least diamond distance from the pixel center, at the origin, to the segment a to b. */
float fillOutline_getSegmentDistance(vec2 a, vec2 b) {
  float distance = min(fillOutline_getEndDistance(a), fillOutline_getEndDistance(b));
  // Between the ends, the distance is least at the pixel's place along the major axis.
  vec2 delta = b - a;
  if (abs(delta.x) >= abs(delta.y)) {
    if ((a.x > 0.0) != (b.x > 0.0)) {
      // The step raises a line that goes up, and lowers any other line.
      float nudge = delta.x * delta.y > 0.0 ? FILL_OUTLINE_NUDGE : -FILL_OUTLINE_NUDGE;
      distance = min(distance, abs(a.y - a.x * delta.y / delta.x + nudge));
    }
  } else if ((a.y > 0.0) != (b.y > 0.0)) {
    distance = min(distance, abs(a.x - a.y * delta.x / delta.y - FILL_OUTLINE_NUDGE));
  }
  return distance;
}

/** The opacity of a pixel, at the origin, at its distance from the line through a and b. */
float fillOutline_getFade(vec2 a, vec2 b) {
  vec2 delta = b - a;
  float distance = abs(a.x * b.y - a.y * b.x) / length(delta);
  return 1.0 - smoothstep(0.0, 1.0, distance);
}

void main(void) {
  // The pixel's center: the interpolated position can be that of a sample of the pixel, on a
  // multisampled canvas, anywhere within it.
  vec2 pixel = floor(vPixel.xy / vPixel.z) + 0.5;
  vec2 start = vEnds.xy - pixel;
  vec2 end = vEnds.zw - pixel;
  if (fillOutline_getSegmentDistance(start, end) >= 0.5 || fillOutline_getEndDistance(end) < 0.5) {
    discard;
  }
  geometry.uv = vec2(0.0);
  fragColor = vColor;
  fragColor.a *= fillOutline_getFade(start, end);
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

/** The WGSL of the same shaders. WGSL interpolates `linear` varyings in screen space. */
const outlineWGSL = (tiled: boolean) => /* wgsl */ `\
const EPSILON: f32 = 0.001;
const FILL_OUTLINE_REACH: f32 = 1.05;
const FILL_OUTLINE_GRID: f32 = 256.0;
const FILL_OUTLINE_NUDGE: f32 = 1.0 / 16384.0;

struct Attributes {
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) outlineStartPositions: vec3<f32>,
  @location(1) outlineEndPositions: vec3<f32>,
  @location(2) outlineStartPositions64Low: vec3<f32>,
  @location(3) outlineEndPositions64Low: vec3<f32>,
  @location(4) instanceStrokeWidths: f32,
  @location(5) instanceColors: vec4<f32>,
  @location(6) rowIndexes: u32,
};

struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) vColor: vec4<f32>,
  @location(1) @interpolate(linear) vPixel: vec2<f32>,
  @location(2) @interpolate(flat) vEnds: vec4<f32>,
  @location(3) @interpolate(flat) pickingColor: vec3<f32>,
};

fn fillOutline_getClipPosition(position: vec3<f32>, position64Low: vec3<f32>) -> vec4<f32> {
  geometry.worldPosition = position;
  let tileOffset = ${tiled ? 'vec3<f32>(instancePathTile.yz, 0.0)' : 'vec3<f32>(0.0)'};
  let projection = project_position_to_clipspace_and_commonspace(position, position64Low, tileOffset);
  geometry.position = projection.commonPosition;
  var clipPosition = projection.clipPosition;
  DECKGL_FILTER_GL_POSITION(&clipPosition, geometry);
  return clipPosition;
}

fn fillOutline_getVisibleRatio(position: vec4<f32>, other: vec4<f32>) -> f32 {
  if (position.w < EPSILON) {
    return (EPSILON - other.w) / (position.w - other.w);
  }
  return 1.0;
}

fn fillOutline_clip(position: vec4<f32>, other: vec4<f32>) -> vec4<f32> {
  if (position.w < EPSILON) {
    let clipped = other + (position - other) * fillOutline_getVisibleRatio(position, other);
    return vec4<f32>(clipped.xyz, EPSILON);
  }
  return position;
}

fn fillOutline_toPixels(clipPosition: vec4<f32>) -> vec2<f32> {
  return (clipPosition.xy / clipPosition.w * 0.5 + 0.5) * project.viewportSize;
}

fn fillOutline_isGlobe() -> bool {
  return project.projectionMode == PROJECTION_MODE_GLOBE || project.projectionMode == PROJECTION_MODE_GLOBE_METER_OFFSETS;
}

fn fillOutline_getGroundStep(clipPosition: vec4<f32>, pixels: vec2<f32>) -> vec2<f32> {
  let offset = pixels / project.viewportSize * 2.0 * clipPosition.w;
  let matrix = project.viewProjectionMatrix;
  let stepX = matrix[0].xy - clipPosition.xy / clipPosition.w * matrix[0].w;
  let stepY = matrix[1].xy - clipPosition.xy / clipPosition.w * matrix[1].w;
  let area = stepX.x * stepY.y - stepX.y * stepY.x;
  if (area == 0.0) {
    return vec2<f32>(0.0);
  }
  return vec2<f32>(offset.x * stepY.y - offset.y * stepY.x, stepX.x * offset.y - stepX.y * offset.x) / area;
}

fn fillOutline_isFarSide(commonPosition: vec3<f32>) -> bool {
  if (!fillOutline_isGlobe()) {
    return false;
  }
#ifdef FILL_TRANSLATE
  let normal = normalize(fillTranslate_getPosition(vec4<f32>(commonPosition, 1.0)).xyz);
#else
  let normal = normalize(commonPosition);
#endif
  let matrix = project.viewProjectionMatrix;
  let wRow = vec3<f32>(matrix[0][3], matrix[1][3], matrix[2][3]);
  if (dot(wRow, wRow) == 0.0) {
    return dot(normal, vec3<f32>(matrix[0][2], matrix[1][2], matrix[2][2])) > 0.0;
  }
  return dot(normal, project.cameraPosition) < GLOBE_RADIUS;
}

fn fillOutline_getEndDistance(end: vec2<f32>) -> f32 {
  return abs(end.x - FILL_OUTLINE_NUDGE) + abs(end.y);
}

fn fillOutline_getFade(a: vec2<f32>, b: vec2<f32>) -> f32 {
  let distance = abs(a.x * b.y - a.y * b.x) / length(b - a);
  return 1.0 - smoothstep(0.0, 1.0, distance);
}

fn fillOutline_getSegmentDistance(a: vec2<f32>, b: vec2<f32>) -> f32 {
  var distance = min(fillOutline_getEndDistance(a), fillOutline_getEndDistance(b));
  let delta = b - a;
  if (abs(delta.x) >= abs(delta.y)) {
    if ((a.x > 0.0) != (b.x > 0.0)) {
      let nudge = select(-FILL_OUTLINE_NUDGE, FILL_OUTLINE_NUDGE, delta.x * delta.y > 0.0);
      distance = min(distance, abs(a.y - a.x * delta.y / delta.x + nudge));
    }
  } else if ((a.y > 0.0) != (b.y > 0.0)) {
    distance = min(distance, abs(a.x - a.y * delta.x / delta.y - FILL_OUTLINE_NUDGE));
  }
  return distance;
}

@vertex
fn vertexMain(attributes: Attributes) -> Varyings {
  var varyings: Varyings;
  geometry.pickingColor = picking_getPickingColorFromIndex(attributes.rowIndexes);
  let corner = attributes.vertexIndex % 4u;
  let isEnd = corner >= 2u;
  let side = select(1.0, -1.0, corner % 2u == 0u);

  // Select the inputs, not the calls: one projection for each end.
  var other = fillOutline_getClipPosition(
    select(attributes.outlineEndPositions, attributes.outlineStartPositions, isEnd),
    select(attributes.outlineEndPositions64Low, attributes.outlineStartPositions64Low, isEnd)
  );
  let otherCommon = geometry.position.xyz;
  var own = fillOutline_getClipPosition(
    select(attributes.outlineStartPositions, attributes.outlineEndPositions, isEnd),
    select(attributes.outlineStartPositions64Low, attributes.outlineEndPositions64Low, isEnd)
  );
  let isFarSide = fillOutline_isFarSide(geometry.position.xyz + otherCommon);
  let isVisible = (own.w >= EPSILON || other.w >= EPSILON) &&
    (own.z >= 0.0 || other.z >= 0.0) && (own.z <= own.w || other.z <= other.w);
  let ownRatio = fillOutline_getVisibleRatio(own, other);
  let otherRatio = fillOutline_getVisibleRatio(other, own);
  own = fillOutline_clip(own, other);
  other = fillOutline_clip(other, own);
  let commonStep = geometry.position.xyz - otherCommon;

  let widthPixels = clamp(
    project_unit_size_to_pixel(attributes.instanceStrokeWidths * path.widthScale, path.widthUnits),
    path.widthMinPixels,
    path.widthMaxPixels
  ) / 2.0;
  var size = vec3<f32>(project_pixel_size_float(widthPixels), project_pixel_size_float(widthPixels), 0.0);
  DECKGL_FILTER_SIZE(&size, geometry);

  let ownPixels = fillOutline_toPixels(own);
  let otherPixels = fillOutline_toPixels(other);
  let ends = select(vec4<f32>(ownPixels, otherPixels), vec4<f32>(otherPixels, ownPixels), isEnd);
  varyings.vEnds = floor(ends * FILL_OUTLINE_GRID + 0.5) / FILL_OUTLINE_GRID;
  let delta = varyings.vEnds.zw - varyings.vEnds.xy;
  let isXMajor = abs(delta.x) >= abs(delta.y);
  let majorLength = select(abs(delta.y), abs(delta.x), isXMajor);
  let minorAxis = select(vec2<f32>(sign(delta.y), 0.0), vec2<f32>(0.0, -sign(delta.x)), isXMajor)
    * select(1.0, -1.0, isFarSide);
  let along = delta / max(majorLength, EPSILON) * FILL_OUTLINE_REACH;
  let offsetPixels = along * select(-1.0, 1.0, isEnd) + minorAxis * side * FILL_OUTLINE_REACH;

  let reachRatio = FILL_OUTLINE_REACH / max(majorLength, EPSILON) * own.w / other.w;
  fillOutline_perspective = 1.0 - (own.w - other.w) / own.w * reachRatio;
  fillOutline_step = ownRatio * otherRatio * reachRatio - (1.0 - ownRatio) * fillOutline_perspective;
  fillOutline_positionPerspective = 1.0;
  fillOutline_positionOffset = vec2<f32>(0.0);
  var depthOffset = 0.0;
  let isOnGround = !fillOutline_isGlobe() && !fillOutline_isRaised && commonStep.z == 0.0 &&
    geometry.position.z + project.commonOrigin.z == 0.0;
  if (isOnGround) {
    let groundStep = fillOutline_getGroundStep(own, offsetPixels);
    let groundClip = project.viewProjectionMatrix * vec4<f32>(groundStep, 0.0, 0.0);
    fillOutline_positionPerspective = 1.0 - groundClip.w / own.w;
    fillOutline_positionOffset = groundStep;
    // The depth of WebGPU, as in \`project_common_position_to_clipspace\`.
    depthOffset = (groundClip.z + groundClip.w) * 0.5 - groundClip.w * own.z / own.w;
  }
  fillOutline_positionOffset -= commonStep.xy * (1.0 - ownRatio) * fillOutline_positionPerspective;
  varyings.position =
    own + vec4<f32>(offsetPixels / project.viewportSize * 2.0 * own.w, depthOffset, 0.0);
  varyings.vPixel = ownPixels + offsetPixels;
  varyings.vColor = vec4<f32>(attributes.instanceColors.rgb, attributes.instanceColors.a * layer.opacity);
  DECKGL_FILTER_PATH_COLOR_VERTEX(&varyings.vColor, vec2<f32>(0.0), 0.0);
  varyings.pickingColor = geometry.pickingColor;

  if (size.x <= 0.0 || majorLength == 0.0 || !isVisible) {
    varyings.position = vec4<f32>(0.0, 0.0, 2.0, 1.0);
  }
#ifdef GLOBE_TILE_CLIP_ENABLED
  // The position hook runs before the strip gets its width.
  globeTileClip_position =
    vec4<f32>(globeTileClip_getPosition(varyings.position), geometry.worldPosition.x);
#endif
  return varyings;
}

@fragment
fn fragmentMain(varyings: Varyings) -> @location(0) vec4<f32> {
  let pixel = floor(varyings.vPixel) + 0.5;
  let start = varyings.vEnds.xy - pixel;
  let end = varyings.vEnds.zw - pixel;
  if (fillOutline_getSegmentDistance(start, end) >= 0.5 || fillOutline_getEndDistance(end) < 0.5) {
    discard;
  }
  fragmentGeometry.uv = vec2<f32>(0.0);
  if (picking.isActive > 0.5) {
    if (!picking_isColorValid(varyings.pickingColor)) {
      discard;
    }
    var extensionColor = vec4<f32>(varyings.pickingColor, 1.0);
    DECKGL_FILTER_COLOR(&extensionColor, fragmentGeometry);
    return picking_getFragmentOutput(varyings.pickingColor, varyings.position);
  }
  var color = varyings.vColor;
  color.a *= fillOutline_getFade(start, end);
  if (picking.isHighlightActive > 0.5) {
    let selected = picking_normalizeColor(picking.highlightedObjectColor);
    if (picking_isColorZero(abs(varyings.pickingColor - selected))) {
      let alpha = picking.highlightColor.a;
      let blendedAlpha = alpha + color.a * (1.0 - alpha);
      let ratio = alpha / max(blendedAlpha, 0.000001);
      color = vec4<f32>(mix(color.rgb, picking.highlightColor.rgb, ratio), blendedAlpha);
    }
  }
  DECKGL_FILTER_COLOR(&color, fragmentGeometry);
  return deckgl_premultiplied_alpha(color);
}
`;

/**
 * The array type of the segment ends: `Float32Array` when every position is a 32-bit float, as
 * the tile-local positions of a map are. deck.gl then reads the low part of a double-precision
 * attribute as the constant 0 on WebGL, in place of a buffer that holds only zeros: the vertex
 * buffers are half as large, and the shader gets the same values. WebGPU always uses
 * `Float64Array`: there deck.gl stores a low part also for 32-bit values, but does not count it
 * when it decides if the old buffer is large enough for a new value.
 */
type OutlinePositions = Float32Array | Float64Array;

/** The vertices and indices of the strips of a layer's segments. */
type OutlineGeometry = {
  /** Each vertex's segment start, 3 values per vertex. */
  startPositions: OutlinePositions;
  /** Each vertex's segment end, 3 values per vertex. */
  endPositions: OutlinePositions;
  /** The two triangles of each segment, 6 indices per segment. */
  indices: Uint32Array;
  /** The first vertex of each object's segments, and their end. */
  vertexStarts: number[];
  /** The first index of each object's segments, and their end. */
  indexStarts: number[];
};

/** The positions of a path tesselator, by object. */
type TesselatedPaths = {
  positions: ArrayLike<number>;
  segmentTypes: ArrayLike<number>;
  instanceCount: number;
  objectStarts: ArrayLike<number>;
  objectCount: number;
};

/** The `segmentTypes` of a path tesselator that marks no segment: the gap between two paths. */
const INVALID_SEGMENT = 4;
/** The two triangles of a segment's strip, by corner: start below, start above, end below, end above. */
const STRIP_INDICES = [0, 1, 2, 2, 1, 3];

/** The tesselated positions of an object, from its first to the start of its last segment. */
function getObjectSpan({instanceCount, objectStarts}: TesselatedPaths, object: number): [number, number] {
  return [objectStarts[object], Math.min(objectStarts[object + 1] ?? instanceCount, instanceCount - 1)];
}

/** The number of segments of an object: each joins one of its positions to the next. */
function countSegments(paths: TesselatedPaths, object: number): number {
  const [start, end] = getObjectSpan(paths, object);
  let count = 0;
  for (let index = start; index < end; index++) {
    if (paths.segmentTypes[index] < INVALID_SEGMENT) {
      count++;
    }
  }
  return count;
}

/** Writes the strips of an object's segments from `segment` on. Returns the segment after them. */
function writeSegments(outline: OutlineGeometry, paths: TesselatedPaths, object: number, segment: number) {
  const {startPositions, endPositions, indices} = outline;
  const {positions, segmentTypes} = paths;
  const [start, end] = getObjectSpan(paths, object);
  for (let index = start; index < end; index++) {
    if (segmentTypes[index] >= INVALID_SEGMENT) {
      continue;
    }
    for (let corner = 0; corner < 4; corner++) {
      for (let axis = 0; axis < 3; axis++) {
        startPositions[segment * 12 + corner * 3 + axis] = positions[index * 3 + axis];
        endPositions[segment * 12 + corner * 3 + axis] = positions[index * 3 + 3 + axis];
      }
    }
    for (let corner = 0; corner < 6; corner++) {
      indices[segment * 6 + corner] = segment * 4 + STRIP_INDICES[corner];
    }
    segment++;
  }
  return segment;
}

/** Whether each position of the tesselated paths is a 32-bit float: `Math.fround` keeps it. */
function hasFloat32Positions({positions, instanceCount}: TesselatedPaths): boolean {
  if (positions instanceof Float32Array) {
    return true;
  }
  const end = Math.min(instanceCount * 3, positions.length);
  for (let index = 0; index < end; index++) {
    if (Math.fround(positions[index]) !== positions[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Strip arrays for `segmentCount` segments, with the strips of `previous` copied in. The
 * positions are 32-bit when `float32` is true, else 64-bit, as those of `previous` are.
 */
function allocateOutline(segmentCount: number, float32: boolean, previous?: OutlineGeometry): OutlineGeometry {
  const Positions = (previous ? previous.startPositions.constructor : float32 ? Float32Array : Float64Array) as
    | Float32ArrayConstructor
    | Float64ArrayConstructor;
  const outline = {
    startPositions: new Positions(segmentCount * 12),
    endPositions: new Positions(segmentCount * 12),
    indices: new Uint32Array(segmentCount * 6),
    vertexStarts: previous ? previous.vertexStarts.slice() : [0],
    indexStarts: previous ? previous.indexStarts.slice() : [0]
  };
  if (previous) {
    outline.startPositions.set(previous.startPositions);
    outline.endPositions.set(previous.endPositions);
    outline.indices.set(previous.indices);
  }
  return outline;
}

/** Appends the end of the next object's strips, at the end of segment `segment`. */
function pushObjectEnd(outline: OutlineGeometry, segment: number) {
  outline.vertexStarts.push(segment * 4);
  outline.indexStarts.push(segment * 6);
}

/**
 * Lays out the segments of a path tesselator as strips: four vertices per segment, with the
 * segment's ends, in the order of the tesselator's objects. Each segment of the tesselator joins
 * one of its positions to the next; the segments between two paths are left out.
 */
function getOutlineGeometry(paths: TesselatedPaths, allowFloat32: boolean): OutlineGeometry {
  let segmentCount = 0;
  for (let index = 0; index + 1 < paths.instanceCount; index++) {
    if (paths.segmentTypes[index] < INVALID_SEGMENT) {
      segmentCount++;
    }
  }
  const outline = allocateOutline(segmentCount, allowFloat32 && hasFloat32Positions(paths));
  let segment = 0;
  for (let object = 0; object < paths.objectCount; object++) {
    segment = writeSegments(outline, paths, object, segment);
    pushObjectEnd(outline, segment);
  }
  return outline;
}

/**
 * Lays out only the objects of a partial update, as a persistent fill packs only its new ranges.
 * A changed object keeps its strips in place: it must have as many segments as before. New
 * objects follow the old ones. Returns null when the layout must start again: when objects were
 * removed, a changed object has another number of segments, or the strips hold 32-bit positions
 * and a position is not a 32-bit float.
 */
function updateOutlineGeometry(
  previous: OutlineGeometry,
  paths: TesselatedPaths,
  ranges: readonly {startRow: number; endRow?: number}[]
): OutlineGeometry | null {
  const oldCount = previous.vertexStarts.length - 1;
  if (paths.objectCount < oldCount || (previous.startPositions instanceof Float32Array && !hasFloat32Positions(paths))) {
    return null;
  }
  const segmentsOf = (object: number) =>
    (previous.vertexStarts[object + 1] - previous.vertexStarts[object]) / 4;
  const changed: number[] = [];
  for (const {startRow, endRow = Infinity} of ranges) {
    for (let object = Math.max(startRow, 0); object < Math.min(endRow, oldCount); object++) {
      if (countSegments(paths, object) !== segmentsOf(object)) {
        return null;
      }
      changed.push(object);
    }
  }
  // The last old object ends before the first new one: its last position starts no segment.
  if (oldCount && paths.objectCount > oldCount && countSegments(paths, oldCount - 1) !== segmentsOf(oldCount - 1)) {
    return null;
  }
  let segmentCount = previous.vertexStarts[oldCount] / 4;
  const added: number[] = [];
  for (let object = oldCount; object < paths.objectCount; object++) {
    segmentCount += countSegments(paths, object);
    added.push(segmentCount);
  }
  const outline = allocateOutline(segmentCount, false, previous);
  for (const object of changed) {
    writeSegments(outline, paths, object, outline.vertexStarts[object] / 4);
  }
  let segment = previous.vertexStarts[oldCount] / 4;
  for (let object = oldCount; object < paths.objectCount; object++) {
    segment = writeSegments(outline, paths, object, segment);
    pushObjectEnd(outline, added[object - oldCount]);
  }
  return outline;
}

/** An attribute manager that adds every attribute with a value per vertex. */
class VertexAttributeManager extends AttributeManager {
  add(attributes: Parameters<AttributeManager['add']>[0]): void {
    super.add(
      Object.fromEntries(
        Object.entries(attributes).map(([name, options]) => [name, {...options, stepMode: 'vertex'}])
      )
    );
  }

  addInstanced(attributes: Parameters<AttributeManager['addInstanced']>[0]): void {
    this.add(attributes);
  }
}

/**
 * Draws a fill's antialiasing outline (`fill-antialias`) as MapLibre GL JS draws it with
 * `gl.LINES`: each edge of each ring on its own, an aliased line one device pixel across, faded with
 * its distance from the line, without joins or caps, also on a multisampled canvas. It draws in one
 * draw call without instancing, with four vertices and two triangles per segment. A `PathLayer`
 * stroke draws an instance per segment, of four triangles three pixels across.
 *
 * It keeps `PathLayer`'s data handling, props, accessors and picking, so that the extensions of a
 * fill's outline apply unchanged: `fill-translate`, the zoom-dependent paint and the feature states,
 * which reach it as colors. Every attribute holds a value per vertex. The line takes the color of
 * the path; its width only hides it at 0.
 */
export class FillOutlineLayer extends PathLayer<any> {
  static layerName = 'FillOutlineLayer';

  declare state: PathLayer['state'] & {
    /** The strips of the segments, laid out at the last change of the tesselated paths. */
    outline?: OutlineGeometry;
    /**
     * Whether the tesselated paths changed since the strips were laid out: `true` for all
     * objects, or the object ranges of a partial update.
     */
    outlineChanged?: boolean | {startRow: number; endRow?: number}[];
  };

  activateViewport(viewport: Viewport): void {
    super.activateViewport(getLayerViewport(this, viewport));
  }

  setChangeFlags(flags: Parameters<Layer['setChangeFlags']>[0]): void {
    keepLayerViewport(this);
    super.setChangeFlags(flags);
  }

  getSubdivisionStep(): number {
    return getPathSubdivisionStep(this, super.getSubdivisionStep());
  }

  getShaders() {
    const tiled = 'getPathTile' in this.props;
    const shaders = super.getShaders();
    const isWGSL = this.context.device.type === 'webgpu';
    return {
      ...shaders,
      modules: [...shaders.modules, fillOutlineModule],
      plugins: getOutlinePlugins(shaders.plugins ?? [], isWGSL),
      vs: outlineVS(tiled),
      fs: FILL_OUTLINE_FS,
      source: outlineWGSL(tiled)
    };
  }

  /** This layer draws no instances: each attribute, also of an extension, holds a value per vertex. */
  protected _getAttributeManager(): AttributeManager {
    const {device, stats, timeline} = this.context;
    return new VertexAttributeManager(device, {id: this.props.id, stats, timeline});
  }

  initializeState() {
    super.initializeState();
    const attributeManager = this.getAttributeManager()!;
    // The positions of `PathLayer`, read by each segment from a window of the path's positions,
    // are replaced by each vertex's own segment ends.
    attributeManager.remove(['vertexPositions', 'pathPositions', 'instanceTypes']);
    const fp64 = this.use64bitPositions();
    attributeManager.add({
      indices: {size: 1, isIndexed: true, noAlloc: true, update: this.calculateOutlineIndices},
      outlineStartPositions: {
        ...this.usePositionTransforms(),
        size: 3,
        type: 'float64',
        fp64,
        transition: false,
        noAlloc: true,
        update: this.calculateOutlineStartPositions
      },
      outlineEndPositions: {
        ...this.usePositionTransforms(),
        size: 3,
        type: 'float64',
        fp64,
        transition: false,
        noAlloc: true,
        update: this.calculateOutlineEndPositions
      }
    });
    recordOwnAttributes(this);
    // Lays the strips out again whenever `PathLayer` tesselates its paths again: only the
    // changed objects for a partial update of its data.
    const {pathTesselator} = this.state;
    const updateGeometry = pathTesselator.updateGeometry;
    pathTesselator.updateGeometry = options => {
      updateGeometry.call(pathTesselator, options);
      const pending = this.state.outlineChanged;
      const {dataChanged} = options;
      this.state.outlineChanged =
        Array.isArray(dataChanged) && pending !== true ? [...(pending || []), ...dataChanged] : true;
    };
  }

  updateState(params: UpdateParameters<this>) {
    updateExtensionState(this);
    super.updateState(params);
    const changed = this.state.outlineChanged;
    if (changed) {
      const {pathTesselator, outline: previous} = this.state;
      const paths: TesselatedPaths = {
        positions: pathTesselator.get('positions') ?? [],
        segmentTypes: pathTesselator.get('segmentTypes') ?? [],
        instanceCount: pathTesselator.instanceCount,
        objectStarts: pathTesselator.vertexStarts,
        objectCount: pathTesselator.vertexStarts.length - 1
      };
      const partial = changed !== true && previous ? updateOutlineGeometry(previous, paths, changed) : null;
      const outline = partial ?? getOutlineGeometry(paths, this.context.device.type !== 'webgpu');
      // Accessors fill each object's range of vertices.
      this.setState({
        outline,
        outlineChanged: false,
        numInstances: outline.vertexStarts[outline.vertexStarts.length - 1],
        startIndices: outline.vertexStarts
      });
      // `Layer.updateState` has invalidated the rows of a partial update in every attribute.
      // New objects get their values also when the data diff leaves them out.
      const oldCount = (previous?.vertexStarts.length ?? 1) - 1;
      if (!partial) {
        this.getAttributeManager()!.invalidateAll();
      } else if (paths.objectCount > oldCount) {
        this.getAttributeManager()!.invalidateAll({startRow: oldCount, endRow: paths.objectCount});
      }
    }
  }

  getBounds(): [number[], number[]] | null {
    return this.context.device.type === 'webgpu'
      ? null
      : (this.getAttributeManager()?.getBounds(['outlineStartPositions']) ?? null);
  }

  _drawLayer(options: Parameters<Layer['_drawLayer']>[0]): void {
    if (!shouldSkipDrapedGeometry(this, options)) {
      super._drawLayer(options);
    }
  }

  draw(options: Parameters<Layer['draw']>[0]) {
    this.state.model?.setVertexCount(this.state.outline?.indices.length ?? 0);
    super.draw(options);
  }

  protected _getModel(): Model {
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      bufferLayout: this.getAttributeManager()!.getBufferLayouts(),
      topology: 'triangle-list',
      vertexCount: 0,
      isInstanced: false
    });
  }

  protected calculateOutlineIndices(attribute: Attribute) {
    // A partial update writes the indices of its objects' segments.
    attribute.startIndices = this.state.outline?.indexStarts ?? null;
    attribute.value = this.state.outline?.indices ?? new Uint32Array(0);
  }

  protected calculateOutlineStartPositions(attribute: Attribute) {
    setOutlinePositions(attribute, this.state.outline, this.state.outline?.startPositions);
  }

  protected calculateOutlineEndPositions(attribute: Attribute) {
    setOutlinePositions(attribute, this.state.outline, this.state.outline?.endPositions);
  }
}

/** Gives a position attribute the segment ends of each vertex. */
function setOutlinePositions(attribute: Attribute, outline: OutlineGeometry | undefined, value?: OutlinePositions) {
  attribute.startIndices = outline?.vertexStarts ?? null;
  const positions = value ?? new Float64Array(0);
  // deck.gl writes a new value into the old buffer, with the old layout, when the buffer is large
  // enough. A 64-bit value interleaves a low part with each position and a 32-bit value does not,
  // so a new array type sets the value with a new layout.
  if (attribute.value && attribute.value.constructor !== positions.constructor) {
    attribute.setData({value: positions});
  }
  attribute.value = positions;
}
