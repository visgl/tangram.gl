// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LabelIconLayer, patchIconShader} from './globe-horizon-extension';
export {patchIconShader} from './globe-horizon-extension';
import type {LabelIconLayerProps} from './globe-horizon-extension';
import type {Accessor, DefaultProps} from '@deck.gl/core';

/** Props of {@link StretchIconLayer}. */
export type StretchIconLayerProps<DataT = unknown> = LabelIconLayerProps<DataT> & {
  /**
   * `[x, y, sides]`. `x` and `y`: how much wider and taller each icon is drawn than its mapping's
   * aspect ratio at `getSize`, before it is turned by `getAngle`. `sides`: 0 when the mapping is a
   * whole image, else what is beyond the sides of the part (see `getIconQuadSides`). Default
   * `[1, 1, 0]`.
   */
  getIconStretch?: Accessor<DataT, [number, number, number]>;
};

/**
 * Where the shaders of `LabelIconLayer` place the corners of the quad. The stretch multiplies the
 * corner there, so that the stretched quad turns with the icon. A part of an image has the pixels of
 * the border itself, so the quad adds none. Each source must contain its pattern.
 */
const GLSL_PATCHES: [RegExp, string][] = [
  [/(\nin vec2 instancePixelOffset;)/, '$1\nin vec3 instanceIconStretch;'],
  [
    /float iconBorder = 1\.0;\s+vec4 iconMargin = vec4\(-1\.0\);/,
    `int iconSides = int(instanceIconStretch.z);
  float iconBorder = iconSides == 0 ? 1.0 : 0.0;
  vec4 iconMargin = vec4((ivec4(iconSides) >> ivec4(0, 2, 4, 6)) & 3) - 1.0;`
  ],
  [/(vec2 pixelOffset = iconCorner)( \+ instanceOffsets;)/, '$1 * instanceIconStretch.xy$2']
];
const WGSL_PATCHES: [RegExp, string][] = [
  [
    /(@location\(9\) instancePixelOffset: vec2<f32>,)/,
    '$1\n  @location(11) instanceIconStretch: vec3<f32>,'
  ],
  [
    /let iconBorder = 1\.0;\s+let iconMargin = vec4<f32>\(-1\.0\);/,
    `let iconSides = u32(inp.instanceIconStretch.z);
  let iconBorder = select(0.0, 1.0, iconSides == 0u);
  let iconMargin =
    vec4<f32>((vec4<u32>(iconSides) >> vec4<u32>(0u, 2u, 4u, 6u)) & vec4<u32>(3u)) - 1.0;`
  ],
  [
    /(var pixelOffset = iconCorner)( \+ inp\.instanceOffsets;)/,
    '$1 * inp.instanceIconStretch.xy$2'
  ]
];

/** The shader patches of {@link StretchIconLayer}, for tests. */
export const STRETCH_ICON_SHADER_PATCHES = {glsl: GLSL_PATCHES, wgsl: WGSL_PATCHES};

const defaultProps: DefaultProps<StretchIconLayerProps> = {
  getIconStretch: {type: 'accessor', value: [1, 1, 0]}
};

/**
 * An `IconLayer` whose icons can be drawn at another aspect ratio than their image's
 * (`getIconStretch`), as the parts of a stretched `icon-text-fit` icon are. WebGL and WebGPU.
 */
export class StretchIconLayer<DataT = unknown, ExtraProps extends {} = {}> extends LabelIconLayer<
  DataT,
  Required<Pick<StretchIconLayerProps<DataT>, 'getIconStretch'>> & ExtraProps
> {
  static layerName = 'StretchIconLayer';
  static defaultProps = defaultProps;

  getShaders() {
    const shaders = super.getShaders();
    return this.context.device.type === 'webgpu'
      ? {...shaders, source: patchIconShader(shaders.source, WGSL_PATCHES)}
      : {...shaders, vs: patchIconShader(shaders.vs, GLSL_PATCHES)};
  }

  initializeState() {
    super.initializeState();
    this.getAttributeManager()!.addInstanced({
      instanceIconStretch: {
        size: 3,
        accessor: 'getIconStretch',
        defaultValue: [1, 1, 0]
      }
    });
  }
}
