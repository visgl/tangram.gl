// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Viewport} from '@deck.gl/core';
import type {ShaderModule} from '@luma.gl/shaders';
import {isGeographicFirstPersonViewport} from './projected-background-layer';

/**
 * Moves a point that lies on the edge between two pixels of an image to the same side in all the
 * fragments of an icon. As the sampler of a GPU does, it rounds to 1/256 of a pixel.
 */
const PIXEL_ROUNDING = (1 / 512).toString();

/**
 * Reads the images of icons as MapLibre GL JS does:
 *
 * - An icon at the size of its image takes the nearest pixel (`isNearest`). Each pixel of its image
 *   is then one pixel of the screen, wherever the icon lies between the pixels of the screen.
 * - Other icons, and all distance fields, mix the four pixels around a point, without mipmaps. The
 *   colors are multiplied by their alpha first, so that the color of a transparent pixel is not
 *   seen.
 * - An image has a border of transparent pixels. MapLibre GL JS adds it in its atlas. In a sprite,
 *   the pixels of other images are there. The quad of an icon has one pixel of the border at each
 *   side of the image, so that the antialiasing of its edges does not fade the image.
 */
export const iconSamplingModule = {
  name: 'iconSampling',
  vs: /* glsl */ `
// The pixels of the image that a quad can read: the first ones, and the ends. \`quad\` has the left,
// top, right and bottom side in the sprite. \`margin\` is the number of pixels of the image beyond
// each side. It is -1 where the last pixels of the quad are the border of the image.
vec4 iconSampling_getFrame(vec4 quad, vec4 margin) {
  return vec4(quad.xy - margin.xy, quad.zw + margin.zw);
}
`,
  fs: /* glsl */ `
vec4 iconSampling_getPixel(sampler2D sprite, vec4 frame, vec2 pixel) {
  if (any(lessThan(pixel + 0.5, frame.xy)) || any(greaterThan(pixel + 0.5, frame.zw))) {
    return vec4(0.0);
  }
  vec4 color = texelFetch(sprite, ivec2(pixel), 0);
  return vec4(color.rgb * color.a, color.a);
}

vec4 iconSampling_getColor(sampler2D sprite, vec4 frame, vec2 position, bool isNearest) {
  vec4 color;
  if (isNearest) {
    color = iconSampling_getPixel(sprite, frame, floor(position + ${PIXEL_ROUNDING}));
  } else {
    vec2 corner = floor(position - 0.5);
    vec2 weight = position - 0.5 - corner;
    color = mix(
      mix(
        iconSampling_getPixel(sprite, frame, corner),
        iconSampling_getPixel(sprite, frame, corner + vec2(1.0, 0.0)),
        weight.x
      ),
      mix(
        iconSampling_getPixel(sprite, frame, corner + vec2(0.0, 1.0)),
        iconSampling_getPixel(sprite, frame, corner + 1.0),
        weight.x
      ),
      weight.y
    );
  }
  return color.a > 0.0 ? vec4(color.rgb / color.a, color.a) : color;
}
`,
  source: /* wgsl */ `
// The pixels of the image that a quad can read: the first ones, and the ends. \`quad\` has the left,
// top, right and bottom side in the sprite. \`margin\` is the number of pixels of the image beyond
// each side. It is -1 where the last pixels of the quad are the border of the image.
fn iconSampling_getFrame(quad: vec4<f32>, margin: vec4<f32>) -> vec4<f32> {
  return vec4<f32>(quad.xy - margin.xy, quad.zw + margin.zw);
}

fn iconSampling_getPixel(
  sprite: texture_2d<f32>, frame: vec4<f32>, pixel: vec2<f32>
) -> vec4<f32> {
  if (any(pixel + 0.5 < frame.xy) || any(pixel + 0.5 > frame.zw)) {
    return vec4<f32>(0.0);
  }
  let color = textureLoad(sprite, vec2<i32>(pixel), 0);
  return vec4<f32>(color.rgb * color.a, color.a);
}

fn iconSampling_getColor(
  sprite: texture_2d<f32>, frame: vec4<f32>, position: vec2<f32>, isNearest: bool
) -> vec4<f32> {
  var color: vec4<f32>;
  if (isNearest) {
    color = iconSampling_getPixel(sprite, frame, floor(position + ${PIXEL_ROUNDING}));
  } else {
    let corner = floor(position - 0.5);
    let weight = position - 0.5 - corner;
    color = mix(
      mix(
        iconSampling_getPixel(sprite, frame, corner),
        iconSampling_getPixel(sprite, frame, corner + vec2<f32>(1.0, 0.0)),
        weight.x
      ),
      mix(
        iconSampling_getPixel(sprite, frame, corner + vec2<f32>(0.0, 1.0)),
        iconSampling_getPixel(sprite, frame, corner + 1.0),
        weight.x
      ),
      weight.y
    );
  }
  if (color.a > 0.0) {
    return vec4<f32>(color.rgb / color.a, color.a);
  }
  return color;
}
`
} as const satisfies ShaderModule;

/**
 * The statements of the shaders of deck.gl's `IconLayer` that place the quad of an icon and read
 * its image, and their new form.
 *
 * WebGPU guarantees only 12 uniform blocks and 16 inter-stage locations, and the extensions of an
 * application need some of them. So this adds none. `isNearest` is in the block of the layer
 * (`uniforms`, GLSL). `vTextureCoords` gets the point in pixels of the sprite and the first pixels
 * of the frame, and `vColorMode` gets the ends of the frame.
 */
export const ICON_SAMPLING_PATCHES: Record<
  'uniforms' | 'vs' | 'fs' | 'wgsl',
  [pattern: RegExp, replacement: string][]
> = {
  uniforms: [[/highp uint rowIndexOffset;/, '$&\n  float isNearest;']],
  vs: [
    [/out float vColorMode;/, 'out vec3 vColorMode;'],
    [/out vec2 vTextureCoords;/, 'out vec4 vTextureCoords;'],
    [
      /vec2 pixelOffset = positions \/ 2\.0 \* iconSize \+ instanceOffsets;/,
      `float iconBorder = 1.0;
  vec4 iconMargin = vec4(-1.0);
  vec2 iconCorner = positions / 2.0 * (iconSize + 2.0 * iconBorder);
  vec2 pixelOffset = iconCorner + instanceOffsets;`
    ],
    [
      /vTextureCoords = mix\(\s*instanceIconFrames\.xy,\s*instanceIconFrames\.xy \+ iconSize,\s*\(positions\.xy \+ 1\.0\) \/ 2\.0\s*\) \/ icon\.iconsTextureDim;/,
      `vec4 iconQuad = vec4(
    instanceIconFrames.xy - iconBorder, instanceIconFrames.xy + iconSize + iconBorder
  );
  vec4 iconFrame = iconSampling_getFrame(iconQuad, iconMargin);
  vTextureCoords = vec4(mix(iconQuad.xy, iconQuad.zw, (positions.xy + 1.0) / 2.0), iconFrame.xy);`
    ],
    [
      /vColorMode = instanceColorModes;/,
      'vColorMode = vec3(instanceColorModes, iconFrame.zw);'
    ]
  ],
  fs: [
    [/in float vColorMode;/, 'in vec3 vColorMode;'],
    [/in vec2 vTextureCoords;/, 'in vec4 vTextureCoords;'],
    [
      /vec4 texColor = texture\(iconsTexture, vTextureCoords\);/,
      `vec4 texColor = iconSampling_getColor(
    iconsTexture, vec4(vTextureCoords.zw, vColorMode.yz), vTextureCoords.xy,
    icon.isNearest > 0.5 && vColorMode.x < 0.5
  );`
    ],
    [/mix\(texColor\.rgb, vColor\.rgb, vColorMode\)/, 'mix(texColor.rgb, vColor.rgb, vColorMode.x)']
  ],
  wgsl: [
    [/rowIndexOffset: u32(?=\s*\};)/, '$&,\n  isNearest: f32'],
    [/vColorMode: f32,/, 'vColorMode: vec3<f32>,'],
    [/vTextureCoords: vec2<f32>,/, 'vTextureCoords: vec4<f32>,'],
    [
      /var pixelOffset = (\w+(?:\.\w+)?) \/ 2\.0 \* iconSize \+ inp\.instanceOffsets;/,
      `let iconBorder = 1.0;
  let iconMargin = vec4<f32>(-1.0);
  let iconCorner = $1 / 2.0 * (iconSize + 2.0 * iconBorder);
  var pixelOffset = iconCorner + inp.instanceOffsets;`
    ],
    [
      /outp\.vTextureCoords = mix\(inp\.instanceIconFrames\.xy, inp\.instanceIconFrames\.xy \+ iconSize, uvMix\) \/ icon\.iconsTextureDim;/,
      `let iconQuad = vec4<f32>(
    inp.instanceIconFrames.xy - iconBorder, inp.instanceIconFrames.xy + iconSize + iconBorder
  );
  let iconFrame = iconSampling_getFrame(iconQuad, iconMargin);
  outp.vTextureCoords = vec4<f32>(mix(iconQuad.xy, iconQuad.zw, uvMix), iconFrame.xy);`
    ],
    [
      /outp\.vColorMode = inp\.instanceColorModes;/,
      'outp.vColorMode = vec3<f32>(inp.instanceColorModes, iconFrame.zw);'
    ],
    [
      /let texColor = textureSample\(iconsTexture, iconsTextureSampler, inp\.vTextureCoords\);/,
      `let texColor = iconSampling_getColor(
    iconsTexture, vec4<f32>(inp.vTextureCoords.zw, inp.vColorMode.yz), inp.vTextureCoords.xy,
    icon.isNearest > 0.5 && inp.vColorMode.x < 0.5
  );`
    ],
    [
      /mix\(texColor\.rgb, inp\.vColor\.rgb, inp\.vColorMode\)/,
      'mix(texColor.rgb, inp.vColor.rgb, inp.vColorMode.x)'
    ]
  ]
};

/**
 * The pixel ratio of a canvas is that of its width in whole pixels. So it can differ a little from
 * the ratio of the screen.
 */
const PIXEL_RATIO_TOLERANCE = 0.01;

/**
 * Whether a view draws each pixel of images with `imagePixelRatio` as one pixel of a screen with
 * `devicePixelRatio`: the ratios are the same, and the camera looks straight down on the map.
 */
export function isDrawnPixelByPixel(
  imagePixelRatio: number,
  devicePixelRatio: number,
  viewport: Viewport
): boolean {
  return (
    imagePixelRatio > 0 &&
    Math.abs(devicePixelRatio / imagePixelRatio - 1) < PIXEL_RATIO_TOLERANCE &&
    !(viewport as {pitch?: number}).pitch &&
    !isGeographicFirstPersonViewport(viewport)
  );
}
