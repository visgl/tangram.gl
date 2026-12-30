// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getSdfIconWGSLPatches, SdfIconExtension} from './sdf-icon-extension';
import {LayerExtension, project} from '@deck.gl/core';
import {IconLayer, _TextBackgroundLayer as TextBackgroundLayer} from '@deck.gl/layers';
import type {DefaultProps, Layer, LayerDrawOptions} from '@deck.gl/core';
import type {DataFilterExtensionProps} from '@deck.gl/extensions';
import type {IconLayerProps} from '@deck.gl/layers';
import type {ShaderModule} from '@luma.gl/shaders';
import {hasGlobeLineGlyphs} from './globe-line-glyph-extension';
import {ICON_SAMPLING_PATCHES, iconSamplingModule, isDrawnPixelByPixel} from './icon-sampling';
import {getStyleZoom} from './projected-viewport';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {isSymbolDrawHidden, withSymbolPaint} from './symbol-perspective-extension';
import type {SymbolPerspectiveExtensionProps} from './symbol-perspective-extension';
import {getViewMotion} from './view-motion';

/**
 * Hides every vertex of an instance whose anchor (`geometry.worldPosition`) lies beyond the
 * globe's horizon. Runs after the collision filter's `DECKGL_FILTER_GL_POSITION` injection
 * (`order: 1`), so its sort depth cannot move a hidden quad back into clip space.
 *
 * In `GlobeView`'s common space the globe is centred at the origin with radius `GLOBE_RADIUS`. As
 * in MapLibre GL JS, the test uses the point of the surface under the anchor, with unit normal
 * `n`:
 * - with a perspective camera at `C`, the point is visible when `dot(n, C) >= GLOBE_RADIUS`, the
 *   camera's side of the plane through the points where lines from the camera touch the globe;
 * - with an orthographic camera, whose rays are parallel, it is visible when the normal does not
 *   point away from the viewer. The fourth row of an orthographic view-projection matrix is
 *   `(0, 0, 0, 1)`, and its third row is the direction in which depth grows.
 *
 * With `SymbolTranslateExtension`, which defines `SYMBOL_TRANSLATE`, the anchor is the translated one,
 * as in MapLibre GL JS. The position hook gets it from that extension.
 */
const globeHorizonModule = createShaderInjectionPlugin({
  name: 'globeHorizon',
  dependencies: [project],
  inject: {
    'vs:#decl': /* glsl */ `
bool tangramBillboardOccluded(vec3 commonPosition) {
#ifdef SYMBOL_TRANSLATE
  commonPosition = fillTranslate_getPosition(vec4(commonPosition, 1.0)).xyz;
#endif
  vec3 wRow = vec3(project.viewProjectionMatrix[0][3],
    project.viewProjectionMatrix[1][3], project.viewProjectionMatrix[2][3]);
  return dot(wRow, wRow) > 0.0 && project_globe_is_occluded(commonPosition);
}
// The native test is perspective-only; the hook below tests parallel rays instead.
#define project_globe_is_occluded tangramBillboardOccluded
`,
    'vs:DECKGL_FILTER_GL_POSITION': {
      order: 1,
      injection: /* glsl */ `
  if (project.projectionMode == PROJECTION_MODE_GLOBE) {
    vec3 globeHorizon_normal = normalize(geometry.position.xyz);
    mat4 globeHorizon_m = project.viewProjectionMatrix;
    vec3 globeHorizon_wRow = vec3(globeHorizon_m[0][3], globeHorizon_m[1][3], globeHorizon_m[2][3]);
    bool globeHorizon_hidden = dot(globeHorizon_wRow, globeHorizon_wRow) == 0.0
      ? dot(globeHorizon_normal, vec3(globeHorizon_m[0][2], globeHorizon_m[1][2], globeHorizon_m[2][2])) > 0.0
      : dot(globeHorizon_normal, project.cameraPosition) < GLOBE_RADIUS;
    if (globeHorizon_hidden) {
      // Every vertex of the quad lands beyond the far plane, so it is clipped. In the collision
      // pass this keeps a hidden label out of the collision map.
      position = vec4(0.0, 0.0, 2.0, 1.0);
    }
  }
`
    }
  }
});

/**
 * Hides labels and icons whose anchor is on the far side of the globe in a `GlobeView`, in the
 * screen pass and in the collision filter's pass. In other views the shader does nothing. WebGL
 * only: on WebGPU the extension adds no shader code.
 *
 * Added to a composite layer such as `TextLayer`, it reaches the character and background
 * sublayers.
 */
export class GlobeHorizonExtension extends LayerExtension {
  static extensionName = 'GlobeHorizonExtension';

  getShaders(this: Layer) {
    if (this.context.device.type === 'webgpu') {
      return {};
    }
    return {plugins: [globeHorizonModule]};
  }
}


/**
 * deck.gl tests the anchor before the position hook. Replace that test so an orthographic
 * view keeps the full visible hemisphere. Perspective views keep the native test. As in
 * `globeHorizonModule`, the test uses the translated anchor of a symbol. No test is left for a layer
 * with a `GlobeLineGlyphExtension`, which tests each vertex.
 */
export function withGlobeHorizonWGSL(source: string, layer: Layer): string {
  const test = 'project_globe_is_occluded(anchorCommon)';
  if (!source.includes(test)) {
    throw new Error('The WGSL billboard horizon test has changed');
  }
  if (hasGlobeLineGlyphs(layer)) {
    return source.replace(test, 'false');
  }
  return source.replace(test, 'label_isOccluded(anchorCommon)') + /* wgsl */ `
fn label_isOccluded(anchorCommon: vec3<f32>) -> bool {
#ifdef SYMBOL_TRANSLATE
  let anchor = fillTranslate_getPosition(vec4<f32>(anchorCommon, 1.0)).xyz;
#else
  let anchor = anchorCommon;
#endif
  let m = project.viewProjectionMatrix;
  let w = vec3<f32>(m[0][3], m[1][3], m[2][3]);
  if (project.projectionMode == PROJECTION_MODE_GLOBE && dot(w, w) == 0.0) {
    let depth = vec3<f32>(m[0][2], m[1][2], m[2][2]);
    return dot(anchor, depth) > 0.0;
  }
  return project_globe_is_occluded(anchor);
}
`;
}

/** Applies `patches` to a shader source, throwing if one does not match: deck.gl changed it. */
export function patchIconShader(source: string, patches: [RegExp, string][]): string {
  return patches.reduce((patched, [pattern, replacement]) => {
    if (!pattern.test(patched)) {
      throw new Error(`LabelIconLayer: the IconLayer shader no longer matches ${pattern}`);
    }
    return patched.replace(pattern, replacement);
  }, source);
}

/** Adds `isNearest` to the uniform block of deck.gl's `IconLayer`. Other modules stay the same. */
function withNearestUniform(module: ShaderModule): ShaderModule {
  if (module.name !== 'icon') {
    return module;
  }
  return {
    ...module,
    vs: patchIconShader(module.vs!, ICON_SAMPLING_PATCHES.uniforms),
    fs: patchIconShader(module.fs!, ICON_SAMPLING_PATCHES.uniforms),
    uniformTypes: {...module.uniformTypes, isNearest: 'f32'}
  };
}

/** Props of {@link LabelIconLayer}. */
export type LabelIconLayerProps<DataT = unknown> = IconLayerProps<DataT> & {
  /**
   * The pixel ratio of the screen on which a pixel of the images is as large as a pixel of the
   * screen. On such a screen, the icons take the nearest pixel of their image, and are as sharp as
   * it, while the map does not zoom or turn and has no pitch, and `symbolSize`, if there is one,
   * draws them at a size of 1. The default, 0, is for icons that are drawn at another size or turned.
   */
  imagePixelRatio?: number;
};

const labelIconDefaultProps: DefaultProps<LabelIconLayerProps> = {
  imagePixelRatio: {type: 'number', value: 0, min: 0},
  // Leaves out only transparent pixels, so that a pointer does not pick them. deck.gl's default,
  // 0.05, also leaves out the faint pixels of an image.
  alphaCutoff: {type: 'number', value: 1 / 512, min: 0, max: 1}
};

/**
 * The icons of labels: an `IconLayer` that reads images as MapLibre GL JS does (see
 * `iconSamplingModule`). WebGL and WebGPU.
 */
export class LabelIconLayer<DataT = unknown, ExtraProps extends {} = {}> extends IconLayer<
  DataT,
  Required<Pick<LabelIconLayerProps<DataT>, 'imagePixelRatio'>> & ExtraProps
> {
  static layerName = 'LabelIconLayer';
  static defaultProps: DefaultProps = labelIconDefaultProps;

  getShaders() {
    const shaders = super.getShaders();
    const modules = [...shaders.modules.map(withNearestUniform), iconSamplingModule];
    if (this.context.device.type !== 'webgpu') {
      return {
        ...shaders,
        vs: withSymbolPaint(this, patchIconShader(shaders.vs, ICON_SAMPLING_PATCHES.vs)),
        fs: patchIconShader(shaders.fs, ICON_SAMPLING_PATCHES.fs),
        modules
      };
    }
    let source = patchIconShader(
      withGlobeHorizonWGSL(shaders.source, this),
      ICON_SAMPLING_PATCHES.wgsl
    );
    if (this.props.extensions.some(extension => extension instanceof SdfIconExtension)) {
      source = patchIconShader(source, getSdfIconWGSLPatches(this));
    }
    return {...shaders, source: withSymbolPaint(this, source), modules};
  }

  draw(options: LayerDrawOptions): void {
    const {imagePixelRatio, symbolSize, filterEnabled, filterSoftRange, filterTransformSize} = this
      .props as LabelIconLayer['props'] &
      SymbolPerspectiveExtensionProps &
      Partial<DataFilterExtensionProps>;
    const devicePixelRatio = options.shaderModuleProps?.project?.devicePixelRatio ?? 1;
    // Each frame counts, also one that does not use the result.
    const viewMotion = getViewMotion(this.context);
    if (isSymbolDrawHidden(this, options)) {
      return;
    }
    const isNearest =
      (viewMotion === 'none' || viewMotion === 'pan') &&
      isDrawnPixelByPixel(imagePixelRatio, devicePixelRatio, this.context.viewport) &&
      (!symbolSize || symbolSize.getLayerSize(getStyleZoom(this.context.viewport)) === 1) &&
      // deck.gl's `DataFilterExtension` makes icons smaller in the soft part of its range.
      !(filterEnabled && filterSoftRange && filterTransformSize);
    this.setShaderModuleProps({icon: {isNearest: isNearest ? 1 : 0}});
    super.draw(options);
  }
}

export class LabelBackgroundLayer extends TextBackgroundLayer {
  static layerName = 'LabelBackgroundLayer';

  getShaders() {
    const shaders = super.getShaders();
    return this.context.device.type === 'webgpu'
      ? {...shaders, source: withGlobeHorizonWGSL(shaders.source, this)}
      : shaders;
  }
}
