// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {LayerExtension} from '@deck.gl/core';
import type {Layer} from '@deck.gl/core';
import type {ShaderPlugin} from '@luma.gl/shaders';
import {createDataTable, writeDataTable} from './data-table';
import type {DataTable} from './data-table';

/** The values in one row of the table. Each label has two values. */
const TABLE_WIDTH = 1024;

/** The numbers of a label in a halo table: its color, then the width and the blur of its halo. */
const LABEL_LENGTH = 8;

/** The halo of a label, in the units of the distance field of its glyphs. */
type HaloValues = {
  /** RGBA, 0-255. */
  color: number[];
  /** How far the halo reaches from the edge of the glyph. */
  width: number;
  /** How far the edge of the halo fades on each side. */
  blur: number;
};

/** The halos of the labels of a layer, for `LabelHaloExtension`; null for a label without one. */
export function createHaloTable(halos: (HaloValues | null)[]): Float32Array {
  const rowLength = TABLE_WIDTH * 4;
  const rows = Math.max(1, Math.ceil((halos.length * LABEL_LENGTH) / rowLength));
  const values = new Float32Array(rows * rowLength);
  halos.forEach((halo, index) => {
    if (halo) {
      const {color, width, blur} = halo;
      const [red, green, blue, alpha = 255] = color;
      values.set(
        [red / 255, green / 255, blue / 255, alpha / 255, width, blur],
        index * LABEL_LENGTH
      );
    }
  });
  return values;
}

const NO_HALOS = createHaloTable([]);

const haloTableGLSL: ShaderPlugin = {
  name: 'labelHaloTable',
  module: {
    name: 'labelHaloTable',
    vs: /* glsl */ `\
uniform highp sampler2D labelHaloTable;
vec4 labelHaloTable_getValue(int index) {
  return texelFetch(labelHaloTable, ivec2(index % ${TABLE_WIDTH}, index / ${TABLE_WIDTH}), 0);
}
`
  }
};

const haloTableWGSL: ShaderPlugin = {
  name: 'labelHaloTable',
  module: {
    name: 'labelHaloTable',
    source: /* wgsl */ `
@group(1) @binding(auto) var<storage, read> labelHaloTable: array<vec4<f32>>;
fn labelHaloTable_getValue(index: u32) -> vec4<f32> {
  return labelHaloTable[index];
}
`
  }
};

/** Props that {@link LabelHaloExtension} adds to a `LabelTextLayer`. */
export type LabelHaloExtensionProps = {
  /** The halo of each label, by its index in the data (see `createHaloTable`). */
  labelHalos?: Float32Array | null;
};

/** The table of a character layer, and the values that it holds. */
type HaloTableState = {
  labelHaloTable?: {table: DataTable; values: Float32Array};
};

/** Whether the glyphs of a layer read their halos from a table. */
export function hasHaloTable(layer: Layer): boolean {
  return layer.props.extensions.some(extension => extension instanceof LabelHaloExtension);
}

/** Releases the table of a character layer, which can outlive the extension in the layer. */
export function destroyHaloTable(layer: Layer): void {
  const state = layer.state as HaloTableState | null;
  state?.labelHaloTable?.table.destroy();
  if (state) {
    state.labelHaloTable = undefined;
  }
}

/**
 * Gives each label of a `LabelTextLayer` a halo of its own, as MapLibre GL JS does. MapLibre has
 * the color, the width and the blur of the halo as attributes of the glyphs. The text already
 * takes 15 of the 16 attributes that a device has at least, so its shaders read these values from
 * a table, by the index of the label. The layer needs an `outlineWidth` above 0 to draw halos. A
 * layer whose labels have the same halo draws it from `outlineColor` and `outlineWidth`, without
 * this extension.
 */
export class LabelHaloExtension extends LayerExtension {
  static extensionName = 'LabelHaloExtension';
  static defaultProps = {
    labelHalos: {type: 'object', value: null, compare: false}
  };

  /** Whether the layer draws the glyphs of the labels (`LabelCharactersLayer`). */
  isEnabled(layer: Layer): boolean {
    return 'sdfRadius' in layer.props;
  }

  getShaders(this: Layer, extension: this): any {
    return extension.isEnabled(this)
      ? {plugins: [this.context.device.type === 'webgpu' ? haloTableWGSL : haloTableGLSL]}
      : null;
  }

  /** Without this, deck.gl gives the glyphs of a layer that is not `pickable` no label index. */
  getNeedsPickingBuffer(this: Layer, extension: this): boolean {
    return extension.isEnabled(this);
  }

  draw(this: Layer<LabelHaloExtensionProps>, _: unknown, extension: this): void {
    if (!extension.isEnabled(this)) {
      return;
    }
    const values = this.props.labelHalos || NO_HALOS;
    const state = this.state as HaloTableState;
    let current = state.labelHaloTable;
    if (current?.values !== values) {
      let table = current?.table;
      if (!table || current?.values.length !== values.length) {
        table?.destroy();
        const height = values.length / (TABLE_WIDTH * 4);
        table = createDataTable(this.context.device, 'rgba32float', TABLE_WIDTH, height);
      }
      writeDataTable(table, values);
      current = {table, values};
      state.labelHaloTable = current;
    }
    this.setShaderModuleProps({labelHaloTable: {labelHaloTable: current.table}} as any);
  }
}
