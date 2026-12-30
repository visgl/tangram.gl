// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Layer, color, picking, project32, type LayerContext, type LayerDrawOptions, type GetPickingInfoParams} from '@deck.gl/core';
import {Model} from '@luma.gl/engine';
import type {ShaderModule} from '@luma.gl/shaders';
import {FillRanges, type FillTile} from './fill-ranges';
import {getStyleZoom} from './projected-viewport';
import {getZoomPaintZoom} from './style-accessor';
import {
  getZoomPaintOffset, ZOOM_PAINT_FILL_COLOR_ROW, ZOOM_PAINT_INTERPOLATION_ROW, type ZoomPaint
} from './zoom-paint-extension';

type Paint = {rgba: [number, number, number, number]; blend: number};
const paint = {
  name: 'rangePaint',
  vs: `layout(std140) uniform rangePaintUniforms {
    vec4 rgba;
    float blend;
  } rangePaint;`,
  source: `struct RangePaintUniforms {
    rgba: vec4<f32>,
    blend: f32,
  };
  @group(0) @binding(auto) var<uniform> rangePaint: RangePaintUniforms;`,
  uniformTypes: {rgba: 'vec4<f32>', blend: 'f32'}
} as const satisfies ShaderModule<Paint>;

// Add the local offset after the projection subtracts the viewport origin. Adding it to
// the world position first would lose precision at high zoom. The tile's Y axis points south.
const vs = `#version 300 es
in vec3 tileFrame;
in vec2 tilePosition;
in float rowIndexes;
in vec4 fillColors;
in vec4 nextFillColors;
out vec2 localPosition;
out vec4 vColor;
void main() {
  geometry.worldPosition = vec3(tileFrame.xy, 0.);
  geometry.pickingColor = picking_getPickingColorFromIndex(rowIndexes);
  vec3 offset = vec3(tilePosition * vec2(tileFrame.z, -tileFrame.z), 0.);
  gl_Position = project_position_to_clipspace(geometry.worldPosition, vec3(0.), offset, geometry.position);
  DECKGL_FILTER_GL_POSITION(gl_Position, geometry);
  localPosition = tilePosition;
  vColor = rangePaint.rgba.a < 0. ? mix(fillColors, nextFillColors, rangePaint.blend) : rangePaint.rgba;
  vColor.a *= layer.opacity;
  DECKGL_FILTER_COLOR(vColor, geometry);
}
`;

// In common space, ClipExtension includes the left and lower edges of a tile.
const fs = `#version 300 es
precision highp float;
in vec2 localPosition;
in vec4 vColor;
out vec4 fragColor;
void main() {
  if (localPosition.x < 0. || localPosition.x >= 1. || localPosition.y <= 0. || localPosition.y > 1.) discard;
  geometry.uv = vec2(0.);
  fragColor = vColor;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

const source = `
struct Attributes {
  @location(0) tileFrame: vec3<f32>,
  @location(1) tilePosition: vec2<f32>,
  @location(2) rowIndexes: u32,
  @location(3) fillColors: vec4<f32>,
  @location(4) nextFillColors: vec4<f32>,
};
struct Varyings {
  @builtin(position) position: vec4<f32>,
  @location(0) localPosition: vec2<f32>,
  @location(1) vColor: vec4<f32>,
  @location(2) pickingColor: vec3<f32>,
};
@vertex
fn vertexMain(a: Attributes) -> Varyings {
  var output: Varyings;
  geometry.worldPosition = vec3<f32>(a.tileFrame.xy, 0.0);
  geometry.pickingColor = picking_getPickingColorFromIndex(a.rowIndexes);
  let offset = vec3<f32>(a.tilePosition * vec2<f32>(a.tileFrame.z, -a.tileFrame.z), 0.0);
  let pos = project_position_to_clipspace_and_commonspace(geometry.worldPosition, vec3<f32>(0.0), offset);
  geometry.position = pos.commonPosition;
  output.position = pos.clipPosition;
  output.localPosition = a.tilePosition;
  output.pickingColor = geometry.pickingColor;
  output.vColor = select(mix(a.fillColors, a.nextFillColors, rangePaint.blend),
    rangePaint.rgba, rangePaint.rgba.a >= 0.0);
  output.vColor.a *= layer.opacity;
  return output;
}

@fragment
fn fragmentMain(input: Varyings) -> @location(0) vec4<f32> {
  let p = input.localPosition;
  if (p.x < 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y > 1.0) { discard; }
  if (picking.isActive > 0.5) {
    if (!picking_isColorValid(input.pickingColor)) { discard; }
    return vec4<f32>(input.pickingColor, 1.0);
  }
  var result = input.vColor;
  DECKGL_FILTER_COLOR(&result, fragmentGeometry);
  return deckgl_premultiplied_alpha(result);
}
`;

type Props = {
  data: FillTile[];
  styleLayerIds: string[];
  styleLayerIndex: number;
  shadowEnabled?: boolean;
  /** Whether the fill has an opacity of 0 in all tiles: only a pick draws it. */
  isInvisible?: boolean;
  zoomPaint?: ZoomPaint;
  zoomPaintBucket?: number;
  zoomPaintGeneration?: {zoom: number};
};
const ATTRIBUTE_COLOR = new Float32Array([0, 0, 0, -1]);
const FILL_OFFSET = getZoomPaintOffset(ZOOM_PAINT_FILL_COLOR_ROW, 0);
const BLEND_OFFSET = getZoomPaintOffset(ZOOM_PAINT_INTERPOLATION_ROW, 0) + 2;

/** One persistent indexed mesh per map fill style. All tiles use the same paint function. */
export class PersistentFillLayer extends Layer<Props> {
  static layerName = 'PersistentFillLayer';
  declare state: {ranges: FillRanges; model: Model};

  // deck.gl transfers the buffers to the next layer but decodes a pending pick on
  // the instance that drew it. Keep its lookup outside the shared layer state.
  private pickRow?: FillRanges['lookup'];

  initializeState(): void {
    this.state = {
      ranges: new FillRanges(this.context.device),
      model: new Model(this.context.device, {
        ...this.getShaders({vs, fs, source, modules: [project32, color, picking, paint]}),
        id: this.id,
        topology: 'triangle-list',
        isInstanced: false,
        vertexCount: 0,
        bufferLayout: [{
          name: 'fillData', byteStride: 32, stepMode: 'vertex',
          attributes: [
            {attribute: 'tileFrame', format: 'float32x3', byteOffset: 0},
            {attribute: 'tilePosition', format: 'float32x2', byteOffset: 12},
            {attribute: 'rowIndexes', format: 'uint32', byteOffset: 20},
            {attribute: 'fillColors', format: 'unorm8x4', byteOffset: 24},
            {attribute: 'nextFillColors', format: 'unorm8x4', byteOffset: 28}
          ]
        }]
      })
    };
  }

  updateState(): void {
    const {ranges, model} = this.state;
    const {vertexBuffer, indexBuffer} = ranges;
    ranges.update(this.props.data);
    if (ranges.vertexBuffer && vertexBuffer !== ranges.vertexBuffer) {
      model.setAttributes({fillData: ranges.vertexBuffer});
    }
    if (ranges.indexBuffer && indexBuffer !== ranges.indexBuffer) {
      model.setIndexBuffer(ranges.indexBuffer);
    }
    model.setIndexCount(ranges.indexCount);
    model.setVertexCount(ranges.indexCount);
  }

  draw(options: LayerDrawOptions): void {
    const {model, ranges} = this.state;
    if (!ranges.indexCount) return;
    if (this.props.isInvisible && !options.shaderModuleProps?.picking?.isActive) return;
    const {zoomPaint, zoomPaintBucket, zoomPaintGeneration} = this.props;
    const values = zoomPaint?.getValues(
      getZoomPaintZoom(getStyleZoom(this.context.viewport), zoomPaintGeneration?.zoom), zoomPaintBucket
    );
    if (values?.[FILL_OFFSET + 3] === 0) return;
    model.shaderInputs.setProps({rangePaint: {
      rgba: values ? values.subarray(FILL_OFFSET, FILL_OFFSET + 4) : ATTRIBUTE_COLOR,
      blend: values?.[BLEND_OFFSET] ?? 0
    }});
    this.pickRow = ranges.lookup;
    // The pick pass encodes the layer ID in the blend constant.
    model.draw(options.renderPass, this.getModelDrawOptions(model, options));
  }

  getPickingInfo({info}: GetPickingInfoParams) {
    return Object.assign(info, this.pickRow?.(info.index));
  }

  finalizeState(context: LayerContext): void {
    super.finalizeState(context);
    this.state.ranges.destroy();
  }
}
