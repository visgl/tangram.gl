// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// deck.gl-community
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer, UpdateParameters} from '@deck.gl/core';
import {isPathLayer} from './line-path-style-extension';
import {getLineBlurWGSL} from './line-style-wgsl';
import {createShaderInjectionPlugin} from './shader-injection-plugin';

export type LineBlurExtensionOptions = {
  /**
   * Reads `getBlur` per path, from an attribute. Otherwise `getBlur` must be a constant, which a
   * uniform carries.
   */
  perFeature: boolean;
};

type LineBlurProps = {
  blur: number;
};

const UNIFORMS = `\
layout(std140) uniform lineBlurUniforms {
  float blur;
} lineBlur;
`;

/**
 * Adds `getBlur` to the `PathLayer`s of a layer drawn with `antialiasing` (for a `GeoJsonLayer`,
 * `lineAntialiasing`): per path, the CSS pixels over which the edges fade out, as MapLibre GL JS
 * draws `line-blur`, and, with a blur of 0, every line's antialiasing. MapLibre fades each edge
 * linearly from the edge, which its antialiasing moves out by half a device pixel, to `blur` plus
 * one device pixel inside it. On deck.gl's antialiased stroke alone, that fade leaves a line
 * narrower than a pixel too faint, so lines without an offset (which is measured in widths) are
 * drawn half a device pixel wider on each side, with their dashes scaled back to the line's width,
 * and faded from their own edge. The fade follows round caps and joins, as in MapLibre. Other
 * sublayers, and layers drawn without `antialiasing`, are left unchanged. `LineOffsetExtension` fades
 * the lines with a `line-offset` or a `line-gap-width`.
 */
export class LineBlurExtension extends LayerExtension<LineBlurExtensionOptions> {
  static extensionName = 'LineBlurExtension';
  static defaultProps = {
    getBlur: {type: 'accessor', value: 0}
  };

  constructor({perFeature = false}: Partial<LineBlurExtensionOptions> = {}) {
    super({perFeature});
  }

  initializeState(this: Layer, context: unknown, extension: this) {
    if (isPathLayer(this) && extension.opts.perFeature) {
      this.getAttributeManager()?.addInstanced({
        instanceLineBlur: {size: 1, accessor: 'getBlur', defaultValue: 0}
      });
    }
  }

  updateState(this: Layer<any>, params: UpdateParameters<Layer<any>>, extension: this) {
    if (!isPathLayer(this)) {
      return;
    }
    const lineBlur: LineBlurProps = {
      blur: extension.opts.perFeature ? 0 : Math.max(0, Number(this.props.getBlur) || 0)
    };
    this.setShaderModuleProps({lineBlur});
  }

  getShaders(this: Layer, extension: this) {
    if (!isPathLayer(this)) {
      return {};
    }
    if (this.context.device.type === 'webgpu') {
      return {plugins: [getLineBlurWGSL(extension.opts.perFeature)]};
    }
    // deck.gl appends these to the layer's and other extensions' code for the same hooks.
    // `edgePixels` is PathLayer's signed distance to the stroke's edge in device pixels, and
    // `fragColor.a` already carries its `smoothedge(0.0, edgePixels)` coverage, which this
    // replaces with MapLibre's linear fade. `smoothedge` is 0 only where MapLibre's fade is 0.
    // The fade measures its own distances, as `edgePixels` does but in Euclidean pixels: the
    // length of the coordinate's screen gradient rather than `fwidth`, which is up to 1.41 times
    // longer on diagonal lines and round caps, where it would shorten the fade. The body uses
    // `vPathPosition.x` rather than its absolute value, whose gradient falls to 0 across the
    // middle of the stroke, where a blur wider than the line keeps it translucent in MapLibre.
    // Gradients are taken before any fragment of the quad is discarded.
    const lineBlur = createShaderInjectionPlugin({
      name: 'lineBlur',
      inject: {
        'vs:#decl': `${UNIFORMS}
#ifdef LINE_BLUR_PER_FEATURE
in float instanceLineBlur;
#endif
out float lineBlur_blur;
out float lineBlur_padPixels;
// The line's width over the drawn stroke's (see DECKGL_FILTER_SIZE).
float lineBlur_widthRatio = 1.0;
`,
        // MapLibre's fade reaches half a device pixel past the line. The stroke is drawn that much
        // wider on each side, and the fade measured from the line's own edge, so that a line
        // narrower than a pixel draws as in MapLibre: with multisampling, the fade would otherwise
        // be cut at the stroke's edge. Dashes, measured in the drawn width, are scaled back in
        // #main-end. Offsets are measured in it too, so offset lines keep their width.
        'vs:DECKGL_FILTER_SIZE': `
  lineBlur_padPixels = 0.0;
#ifndef PATH_STYLE_OFFSET
  if (size.x > 0.0) {
    // \`size\` is half the stroke's width.
    vec2 lineBlur_pad = vec2(0.5 / project.devicePixelRatio);
    lineBlur_pad = path.billboard ? lineBlur_pad : project_pixel_size(lineBlur_pad);
    lineBlur_widthRatio = size.x / (size.x + lineBlur_pad.x);
    size.xy += lineBlur_pad;
    lineBlur_padPixels = 0.5;
  }
#endif
`,
        'vs:#main-end': `
#if defined(DASH_ENABLED) && !defined(PATH_STYLE_OFFSET)
  // PathStyleExtension measured the dashes in the drawn stroke's widths, MapLibre in the line's.
  // Offset lines are not widened, and keep the dash phase that the offset shader corrects.
  pathStyle_dashArray *= lineBlur_widthRatio;
#ifdef DASH_MODE_PATH
  float lineBlur_dashUnit = pathStyle_dashArray.x + pathStyle_dashArray.y;
  float lineBlur_dashPeriod = pathStyle.dashAlignMode == 0.0
    ? lineBlur_dashUnit
    : pathStyle_dashPathLength / max(round(pathStyle_dashPathLength / max(lineBlur_dashUnit, 0.0001)), 1.0);
  pathStyle_dashOffset = lineBlur_dashPeriod > 0.0 ? mod(dashOffsetAndLength.x, lineBlur_dashPeriod) : 0.0;
#endif
#endif
#ifdef LINE_BLUR_PER_FEATURE
  lineBlur_blur = instanceLineBlur;
#else
  lineBlur_blur = lineBlur.blur;
#endif
  // In device pixels.
  lineBlur_blur *= project.devicePixelRatio;
`,
        'fs:#decl': `${UNIFORMS}
in float lineBlur_blur;
in float lineBlur_padPixels;
`,
        'fs:#main-start': `
  float lineBlur_bodyGradient = max(
    length(vec2(dFdx(vPathPosition.x), dFdy(vPathPosition.x))), 1e-6
  );
  float lineBlur_cornerCoord = length(vCornerOffset);
  // Around the corner's center, neighboring pixels can have the same distance from it, so take the
  // gradient of the offset along its own direction, not the difference of the distances.
  vec2 lineBlur_cornerDirection = vCornerOffset / max(lineBlur_cornerCoord, 1e-6);
  float lineBlur_cornerGradient = max(
    length(vec2(
      dot(dFdx(vCornerOffset), lineBlur_cornerDirection),
      dot(dFdy(vCornerOffset), lineBlur_cornerDirection)
    )),
    1e-6
  );
`,
        'fs:#main-end': `
#ifdef ANTIALIASING
  float lineBlur_coverage = smoothedge(0.0, edgePixels);
  // In device pixels, as edgePixels. A round cap or join is bounded by both its circle and the
  // stroke's width, as PathLayer bounds it.
  float lineBlur_edgePixels = (1.0 - abs(vPathPosition.x)) / lineBlur_bodyGradient;
  if (isRound && isCorner) {
    lineBlur_edgePixels = min(
      lineBlur_edgePixels, (1.0 - lineBlur_cornerCoord) / lineBlur_cornerGradient
    );
  }
  lineBlur_edgePixels -= lineBlur_padPixels;
  // Picking colors keep the coverage PathLayer gave them.
  float lineBlur_fade = lineBlur_coverage;
  if (lineBlur_coverage > 0.0 && !bool(picking.isActive)) {
    lineBlur_fade = clamp(
      (lineBlur_edgePixels + 0.5) / (lineBlur_blur + 1.0), 0.0, 1.0
    );
    fragColor.a *= lineBlur_fade / lineBlur_coverage;
  }
#endif
`
      },
      uniformTypes: {blur: 'f32'}
    });
    return {
      plugins: [lineBlur],
      defines: {LINE_BLUR_ENABLED: true, LINE_BLUR_PER_FEATURE: extension.opts.perFeature}
    };
  }
}
