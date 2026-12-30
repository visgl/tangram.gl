// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Accessor, Layer} from '@deck.gl/core';
import {hasSymbolPerspective, SYMBOL_HALO_SCALE} from './symbol-perspective-extension';

/**
 * The sprite SDF convention of the style specification, as MapLibre GL JS reads it: the image's
 * alpha channel holds the signed distance to the shape's edge, with the edge at
 * `SDF_ICON_EDGE` (192 / 256), and the distance falls by `1 / SDF_ICON_PIXELS` per pixel of the
 * image drawn at `icon-size` 1.
 */
export const SDF_ICON_EDGE = 0.75;

/** Image pixels of distance per unit of the alpha channel, see {@link SDF_ICON_EDGE}. */
export const SDF_ICON_PIXELS = 8;

/**
 * Widest `icon-halo-width`, in pixels at `icon-size` 1, that the distance field holds: a wider
 * halo reaches past the field and fills the image's quad, as in MapLibre GL JS.
 */
export const MAX_SDF_ICON_HALO_WIDTH = SDF_ICON_EDGE * SDF_ICON_PIXELS;

const sdfIconModule = {
  name: 'sdfIcon',
  vs: /* glsl */ `\
in vec4 instanceSdfIcons;
in vec4 instanceSdfIconHaloColors;
out vec4 sdfIcon_params;
out vec4 sdfIcon_haloColor;
`,
  fs: /* glsl */ `\
in vec4 sdfIcon_params;
in vec4 sdfIcon_haloColor;
`
} as const;

/**
 * The statement of deck.gl's `IconLayer` fragment shader that sets the alpha of the icon from its
 * image. The extension replaces that alpha, and the color, for SDF icons just after it, before the
 * alpha cutoff discards the fragment.
 */
export const ICON_ALPHA_STATEMENT = 'float a = texColor.a * layer.opacity * vColor.a;';

/** The constants above as shader float literals. */
const SHADER_EDGE = SDF_ICON_EDGE.toFixed(2);
const SHADER_PIXELS = SDF_ICON_PIXELS.toFixed(1);
const SHADER_HALO_ORIGIN = MAX_SDF_ICON_HALO_WIDTH.toFixed(1);

const getInjection = (haloScale: string) => ({
  // `sdfIcon_params`: whether the icon is an SDF image, the fill edge's smoothing, the halo's
  // outer edge and the halo edges' smoothing, all in units of the alpha channel. As in MapLibre
  // GL JS's `symbol_sdf` shader, the edges smooth over 0.105 / devicePixelRatio, divided by the
  // icon's size against its image, and a blur widens the halo edges by `1.19 * blur / 8`.
  'vs:#main-end': /* glsl */ `
  vec2 sdfIcon_scale = ${haloScale} / max(instanceSdfIcons.y, 1e-6);
  float sdfIcon_edgeGamma = 0.105 / max(project.devicePixelRatio, 1e-6);
  float sdfIcon_haloWidth = instanceSdfIcons.z * sdfIcon_scale.x;
  float sdfIcon_haloEdge = (${SHADER_HALO_ORIGIN} - sdfIcon_haloWidth) / ${SHADER_PIXELS};
  float sdfIcon_haloBlur = instanceSdfIcons.w * 1.19 / ${SHADER_PIXELS};
  sdfIcon_params = vec4(
    instanceSdfIcons.x,
    sdfIcon_edgeGamma * sdfIcon_scale.y,
    sdfIcon_haloEdge,
    (sdfIcon_haloBlur + sdfIcon_edgeGamma) * sdfIcon_scale.y
  );
  sdfIcon_haloColor = instanceSdfIconHaloColors;
`,
  [ICON_ALPHA_STATEMENT]: /* glsl */ `
  if (sdfIcon_params.x > 0.5) {
    float sdfIcon_distance = texColor.a;
    float sdfIcon_edge = ${SHADER_EDGE};
    float sdfIcon_gamma = sdfIcon_params.y;
    float sdfIcon_fill = vColor.a *
      smoothstep(sdfIcon_edge - sdfIcon_gamma, sdfIcon_edge + sdfIcon_gamma, sdfIcon_distance);
    float sdfIcon_halo = 0.0;
    if (sdfIcon_haloColor.a > 0.0) {
      // The halo is a ring: it fades out inside the fill's edge, so that a translucent fill does
      // not show it, and fades in at its outer edge.
      float sdfIcon_haloGamma = sdfIcon_params.w;
      float sdfIcon_inside = smoothstep(
        sdfIcon_edge, sdfIcon_edge + 2.0 * sdfIcon_haloGamma, sdfIcon_distance
      );
      float sdfIcon_outside = smoothstep(
        sdfIcon_params.z - sdfIcon_haloGamma, sdfIcon_params.z + sdfIcon_haloGamma, sdfIcon_distance
      );
      sdfIcon_halo = sdfIcon_haloColor.a * min(sdfIcon_outside, 1.0 - sdfIcon_inside);
    }
    // The fill over the halo, in one pass.
    float sdfIcon_alpha = sdfIcon_fill + (1.0 - sdfIcon_fill) * sdfIcon_halo;
    if (sdfIcon_alpha > 0.0) {
      vec3 sdfIcon_haloRgb = (1.0 - sdfIcon_fill) * sdfIcon_halo * sdfIcon_haloColor.rgb;
      color = (sdfIcon_fill * vColor.rgb + sdfIcon_haloRgb) / sdfIcon_alpha;
    }
    a = sdfIcon_alpha * layer.opacity;
  }
`
});

// IconLayer reserves location 10 for row indexes and StretchIconLayer uses 11.
// Set the fill and halo before the alpha cutoff so picking uses the same coverage.
export const getSdfIconWGSLPatches = (layer: Layer): [RegExp, string][] => [
  [/@location\(9\) instancePixelOffset: vec2<f32>,/, `$&
  @location(12) instanceSdfIcons: vec4<f32>,
  @location(13) instanceSdfIconHaloColors: vec4<f32>,`],
  [/@location\(4\) pickingColor: vec3<f32>,/, `$&
  @location(5) @interpolate(flat) sdfParams: vec4<f32>,
  @location(6) @interpolate(flat) haloColor: vec4<f32>,`],
  [/outp\.vColor = inp\.instanceColors;/, /* wgsl */ `$&
  let sdfIcon = inp.instanceSdfIcons;
  let scale = ${hasSymbolPerspective(layer) ? SYMBOL_HALO_SCALE : 'vec2<f32>(1.0)'} / max(sdfIcon.y, 1e-6);
  let edgeGamma = 0.105 / max(project.devicePixelRatio, 1e-6);
  let haloEdge = (${SHADER_HALO_ORIGIN} - sdfIcon.z * scale.x) / ${SHADER_PIXELS};
  let haloBlur = sdfIcon.w * 1.19 / ${SHADER_PIXELS};
  outp.sdfParams = vec4<f32>(sdfIcon.x, edgeGamma * scale.y, haloEdge, (haloBlur + edgeGamma) * scale.y);
  outp.haloColor = inp.instanceSdfIconHaloColors;`],
  [/let rgb = mix\(texColor.rgb, inp.vColor.rgb, inp.vColorMode\);\s+let a = texColor.a \* layer.opacity \* inp.vColor.a;/,
  /* wgsl */ `var rgb = mix(texColor.rgb, inp.vColor.rgb, inp.vColorMode);
  var a = texColor.a * layer.opacity * inp.vColor.a;
  if (inp.sdfParams.x > 0.5) {
    let edge = ${SHADER_EDGE};
    let gamma = inp.sdfParams.y;
    let fill = inp.vColor.a * smoothstep(edge - gamma, edge + gamma, texColor.a);
    let haloEdge = inp.sdfParams.z;
    let haloGamma = inp.sdfParams.w;
    let inside = smoothstep(edge, edge + 2.0 * haloGamma, texColor.a);
    let outside = smoothstep(haloEdge - haloGamma, haloEdge + haloGamma, texColor.a);
    let halo = (1.0 - fill) * inp.haloColor.a * min(outside, 1.0 - inside);
    let alpha = fill + halo;
    if (alpha > 0.0) {
      rgb = (fill * inp.vColor.rgb + halo * inp.haloColor.rgb) / alpha;
    }
    a = alpha * layer.opacity;
  }`]
];

/** Props that {@link SdfIconExtension} adds to an `IconLayer`. */
export type SdfIconExtensionProps<DataT = unknown> = {
  /**
   * Per icon: `[sdf, iconSize, haloWidth, haloBlur]`. `sdf` is 1 for an SDF image and 0 for any
   * other image, which draws as without the extension. `iconSize` is the `icon-size` scale
   * (not the size in pixels), `haloWidth` and `haloBlur` are `icon-halo-width` and
   * `icon-halo-blur` in pixels. Default `[0, 1, 0, 0]`.
   */
  getSdfIcon?: Accessor<DataT, [number, number, number, number]>;
  /**
   * Per icon: the `icon-halo-color`, RGBA with alpha in 0-255, already faded by `icon-opacity`.
   * A transparent color draws no halo. Default `[0, 0, 0, 0]`.
   */
  getSdfIconHaloColor?: Accessor<DataT, number[]>;
};

/**
 * Draws the SDF images of an `IconLayer` as MapLibre GL JS draws them (its `symbol_sdf` shader):
 * the image's alpha is a distance field, not a mask. The fill (`getColor`, the `icon-color`) ends
 * at the distance field's edge, antialiased over about one device pixel, and a halo
 * (`icon-halo-color`, `icon-halo-width`, `icon-halo-blur`) rings it from that edge outward, all
 * per icon. The fill is drawn over the halo in one pass. Other images draw unchanged. On WebGPU,
 * LabelIconLayer reads the same attributes before the alpha cutoff.
 */
export class SdfIconExtension extends LayerExtension {
  static extensionName = 'SdfIconExtension';
  static defaultProps = {
    getSdfIcon: {type: 'accessor', value: [0, 1, 0, 0]},
    getSdfIconHaloColor: {type: 'accessor', value: [0, 0, 0, 0]}
  };

  getShaders(this: Layer<SdfIconExtensionProps>) {
    if (this.context.device.type === 'webgpu') {
      return {};
    }
    const haloScale = hasSymbolPerspective(this) ? SYMBOL_HALO_SCALE : 'vec2(1.0)';
    return {modules: [sdfIconModule], inject: getInjection(haloScale)};
  }

  initializeState(this: Layer<SdfIconExtensionProps>) {
    this.getAttributeManager()?.addInstanced({
      instanceSdfIcons: {size: 4, accessor: 'getSdfIcon', defaultValue: [0, 1, 0, 0]},
      instanceSdfIconHaloColors: {
        size: 4,
        type: 'unorm8',
        accessor: 'getSdfIconHaloColor',
        defaultValue: [0, 0, 0, 0]
      }
    });
  }
}
