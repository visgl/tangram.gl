// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {getSdfIconWGSLPatches, SdfIconExtension} from './sdf-icon-extension';
import {LayerExtension, project} from '@deck.gl/core';
import {IconLayer, _TextBackgroundLayer as TextBackgroundLayer} from '@deck.gl/layers';
import type {Layer} from '@deck.gl/core';
import {createShaderInjectionPlugin} from './shader-injection-plugin';
import {isSymbolDrawHidden, withSymbolPaint} from './symbol-perspective-extension';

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
 * `globeHorizonModule`, the test uses the translated anchor of a symbol.
 */
export function withGlobeHorizonWGSL(source: string): string {
  const test = 'project_globe_is_occluded(anchorCommon)';
  if (!source.includes(test)) {
    throw new Error('The WGSL billboard horizon test has changed');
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

export class LabelIconLayer<DataT = unknown, ExtraProps extends {} = {}> extends IconLayer<DataT, ExtraProps> {
  static layerName = 'LabelIconLayer';

  getShaders() {
    const shaders = super.getShaders();
    if (this.context.device.type !== 'webgpu') {
      return {...shaders, vs: withSymbolPaint(this, shaders.vs)};
    }
    let source = withGlobeHorizonWGSL(shaders.source);
    if (this.props.extensions.some(extension => extension instanceof SdfIconExtension)) {
      source = patchIconShader(source, getSdfIconWGSLPatches(this));
    }
    return {...shaders, source: withSymbolPaint(this, source)};
  }

  draw(params: any): void {
    if (!isSymbolDrawHidden(this, params)) {
      super.draw(params);
    }
  }
}

export class LabelBackgroundLayer extends TextBackgroundLayer {
  static layerName = 'LabelBackgroundLayer';

  getShaders() {
    const shaders = super.getShaders();
    return this.context.device.type === 'webgpu'
      ? {...shaders, source: withGlobeHorizonWGSL(shaders.source)}
      : shaders;
  }
}
