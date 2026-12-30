// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// MapLibre GL JS
// SPDX-License-Identifier: BSD-3-Clause
// Copyright (c) 2023, MapLibre contributors

/**
 * @license
 * Portions of this file are adapted from MapLibre GL JS v6.13.0,
 * src/geo/projection/mercator_transform.ts, under this license (see also THIRD-PARTY-NOTICES.md):
 *
 * Copyright (c) 2023, MapLibre contributors
 *
 * All rights reserved.
 *
 * Redistribution and use in source and binary forms, with or without modification,
 * are permitted provided that the following conditions are met:
 *
 *     * Redistributions of source code must retain the above copyright notice,
 *       this list of conditions and the following disclaimer.
 *     * Redistributions in binary form must reproduce the above copyright notice,
 *       this list of conditions and the following disclaimer in the documentation
 *       and/or other materials provided with the distribution.
 *     * Neither the name of MapLibre GL JS nor the names of its contributors
 *       may be used to endorse or promote products derived from this software
 *       without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 * "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 * LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 * A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
 * CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 * EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 * PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 * PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 * LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 * NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 * SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

import {WebMercatorViewport} from '@deck.gl/core';
import type {Viewport} from '@deck.gl/core';
import type {BitmapLayer} from '@deck.gl/layers';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {vec4} from '@math.gl/core/matrix';
import {MERCATOR_WORLD_SIZE} from './projected-viewport';
import {getViewMotion} from './view-motion';

/** The uniforms of `pixelGridPlugin`. */
type PixelGridUniforms = {
  /** The top left, top right, bottom left and bottom right corner of the image, in clip space. */
  corners?: number[];
  /** The x and the y of the same corners, in the common space of the vertex shader. */
  commonX?: number[];
  commonY?: number[];
  hasCorners: number;
  /** Moves each vertex, or each corner, in clip space. */
  shift: number[];
  /** The same shift in common space. */
  commonShift: number[];
};

/** `GPUShaderStage.VERTEX`, which only a browser with WebGPU has. */
const VERTEX_STAGE = 1;

const NO_SHIFT: PixelGridUniforms = {hasCorners: 0, shift: [0, 0, 0, 0], commonShift: [0, 0]};

/** Moves the image of a `BitmapLayer` on the screen (see `getPixelGridUniforms`). */
const pixelGridPlugin: ShaderPlugin = {
  name: 'pixelGrid',
  module: {
    name: 'pixelGrid',
    vs: /* glsl */ `\
layout(std140) uniform pixelGridUniforms {
  mat4 corners;
  vec4 commonX;
  vec4 commonY;
  vec4 shift;
  vec2 commonShift;
  float hasCorners;
} pixelGrid;

int pixelGrid_getCorner(vec2 uv) {
  return int(uv.x) + 2 * int(uv.y);
}

vec4 pixelGrid_moveCommonPosition(vec4 commonPosition, vec2 uv) {
  if (pixelGrid.hasCorners > 0.5) {
    int corner = pixelGrid_getCorner(uv);
    commonPosition.xy = vec2(pixelGrid.commonX[corner], pixelGrid.commonY[corner]);
  }
  commonPosition.xy += pixelGrid.commonShift;
  return commonPosition;
}
`,
    source: /* wgsl */ `\
struct PixelGridUniforms {
  corners: mat4x4<f32>,
  commonX: vec4<f32>,
  commonY: vec4<f32>,
  shift: vec4<f32>,
  commonShift: vec2<f32>,
  hasCorners: f32,
};
@group(0) @binding(auto) var<uniform> pixelGrid: PixelGridUniforms;

fn pixelGrid_getCorner(uv: vec2<f32>) -> i32 {
  return i32(uv.x) + 2 * i32(uv.y);
}

fn pixelGrid_moveCommonPosition(commonPosition: vec4<f32>, uv: vec2<f32>) -> vec4<f32> {
  var position = commonPosition.xy;
  if (pixelGrid.hasCorners > 0.5) {
    let corner = pixelGrid_getCorner(uv);
    position = vec2<f32>(pixelGrid.commonX[corner], pixelGrid.commonY[corner]);
  }
  return vec4<f32>(position + pixelGrid.commonShift, commonPosition.zw);
}
`,
    uniformTypes: {
      corners: 'mat4x4<f32>',
      commonX: 'vec4<f32>',
      commonY: 'vec4<f32>',
      shift: 'vec4<f32>',
      commonShift: 'vec2<f32>',
      hasCorners: 'f32'
    },
    // Only the vertex shader uses this block. A WebGPU device can have a limit of 12 blocks in each
    // stage, and the extensions of an application need blocks too.
    bindingLayout: [{name: 'pixelGrid', group: 0, visibility: VERTEX_STAGE}]
  },
  injections: [
    {
      stage: 'vertex',
      target: 'DECKGL_FILTER_GL_POSITION',
      // Before the extensions, which can move the vertices again.
      order: -1,
      glsl: /* glsl */ `\
  if (pixelGrid.hasCorners > 0.5) {
    position = pixelGrid.corners[pixelGrid_getCorner(geometry.uv)];
  }
  position += pixelGrid.shift;
  geometry.position = pixelGrid_moveCommonPosition(geometry.position, geometry.uv);
`,
      wgsl: /* wgsl */ `\
  if (pixelGrid.hasCorners > 0.5) {
    *position = pixelGrid.corners[pixelGrid_getCorner(geometry.uv)];
  }
  *position += pixelGrid.shift;
`
    },
    {
      // The function above has a copy of `geometry`. Some extensions read it at the end.
      stage: 'vertex',
      target: '#main-end',
      order: -1,
      glsl: 'geometry.position = pixelGrid_moveCommonPosition(geometry.position, geometry.uv);'
    }
  ]
};

/** The call of the extensions in the WGSL shader of `BitmapLayer`. */
const WGSL_FILTER = 'DECKGL_FILTER_GL_POSITION(&output.position, geometry);';

/**
 * Adds the shift to the pixel grid to the shaders of a `BitmapLayer`.
 *
 * An extension that clips, masks or draws a shadow at a place of the map still does so at this
 * place, and at the same pixels as in other layers. So the common position moves with the image. In
 * WGSL, an injection cannot change `geometry`, because the parameters of a function are constants.
 */
export function addPixelGrid(shaders: any): any {
  return {
    ...shaders,
    source: shaders.source.replace(
      WGSL_FILTER,
      `geometry.position = pixelGrid_moveCommonPosition(geometry.position, geometry.uv);
  ${WGSL_FILTER}`
    ),
    plugins: [...(shaders.plugins ?? []), pixelGridPlugin]
  };
}

/**
 * The center of a map, in pixels from the top left corner of the world, with the arithmetic of
 * MapLibre GL JS. The `center` of deck.gl has other rounding errors, which can move a center on the
 * edge of a pixel to the next one.
 */
function getCenterInPixels(viewport: WebMercatorViewport): [number, number] {
  const {longitude, latitude, center, scale} = viewport;
  const worldSize = MERCATOR_WORLD_SIZE * scale;
  const tangent = Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360);
  const x = ((180 + longitude) / 360) * worldSize;
  const y = ((180 - (180 / Math.PI) * Math.log(tangent)) / 360) * worldSize;
  // The `position` of a view moves its center.
  const [flatX, flatY] = viewport.projectFlat([longitude, latitude]);
  return [x + (center[0] - flatX) * scale, y - (center[1] - flatY) * scale];
}

/**
 * How far MapLibre GL JS moves the images of a flat map at rest, in pixels to the east and to the
 * south. The corners of a tile are then on pixels, if the zoom is an integer and the map is not
 * turned or turned by a quarter: a pixel of the screen shows one pixel of a tile. These are CSS
 * pixels: with a fractional pixel ratio, a corner can be between two pixels of the screen.
 *
 * The shift is half a pixel at most, but up to about 1.2 pixels on a turned map with an odd width or
 * height.
 */
export function getPixelGridShift(viewport: WebMercatorViewport): [number, number] {
  const {width, height, bearing} = viewport;
  const [x, y] = getCenterInPixels(viewport);
  // The center of an odd width or height is the middle of a pixel.
  const middleX = (width % 2) / 2;
  const middleY = (height % 2) / 2;
  const angle = (bearing * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const shiftX = x - Math.round(x) + cos * middleX - sin * middleY;
  const shiftY = y - Math.round(y) + cos * middleY - sin * middleX;
  return [shiftX > 0.5 ? shiftX - 1 : shiftX, shiftY > 0.5 ? shiftY - 1 : shiftY];
}

/**
 * Returns the uniforms of the module `pixelGrid` for one draw of a layer. They move its image to the
 * pixel grid, as MapLibre GL JS does (see `getPixelGridShift`), while the view rests: then a raster
 * basemap at an integer zoom is sharp. A view that moves would show the steps of the shift.
 *
 * The corners of a tile come from here, and not from the vertex shader. deck.gl projects them with
 * 32 bits at zooms below 12, which moves them by up to a fourth of a pixel. The vertex shader
 * projects the other images: with more vertices, above the ground, with `wrapLongitude` or in
 * another coordinate system.
 *
 * `viewport` is the viewport of the draw: that of a world copy, for example.
 */
export function getPixelGridUniforms(
  layer: BitmapLayer<any>,
  viewport: Viewport | undefined
): PixelGridUniforms {
  const view = layer.context.viewport;
  if (
    !viewport ||
    !(view instanceof WebMercatorViewport) ||
    getViewMotion(layer.context) !== 'none'
  ) {
    return NO_SHIFT;
  }

  const [x, y] = getPixelGridShift(view);
  const toClipSpace = (position: number[]): number[] => {
    const clip = vec4.transformMat4([], position, viewport.viewProjectionMatrix) as number[];
    if (layer.context.device.type === 'webgpu') {
      // The depth is 0 to 1, and not -1 to 1.
      clip[2] = (clip[2] + clip[3]) / 2;
    }
    return clip;
  };
  const commonShift = [x / view.scale, -y / view.scale];
  const shift = toClipSpace([...commonShift, 0, 0]);

  const {coordinateSystem, wrapLongitude} = layer.props;
  const {mesh, typedMesh} = layer.state;
  const isLngLat = coordinateSystem === 'default' || coordinateSystem === 'lnglat';
  if (typedMesh || mesh?.positions.length !== 12 || !isLngLat || wrapLongitude) {
    return {hasCorners: 0, shift, commonShift};
  }
  const {positions, texCoords} = mesh;
  const corners: number[] = [];
  const commonX: number[] = [];
  const commonY: number[] = [];
  for (let vertex = 0; vertex < 4; vertex++) {
    const position = [...positions.subarray(vertex * 3, vertex * 3 + 3)];
    const common = layer.projectPosition(position, {viewport, autoOffset: false});
    if (common[2] !== 0) {
      return {hasCorners: 0, shift, commonShift};
    }
    const corner = texCoords[vertex * 2] + 2 * texCoords[vertex * 2 + 1];
    toClipSpace([...common, 1]).forEach((value, i) => {
      corners[corner * 4 + i] = value;
    });
    // The common space of the vertex shader starts near the center of the map at large zooms.
    [commonX[corner], commonY[corner]] = layer.projectPosition(position, {viewport});
  }
  return {hasCorners: 1, corners, commonX, commonY, shift, commonShift};
}
