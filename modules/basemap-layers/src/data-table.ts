// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Buffer} from '@luma.gl/core';
import type {Device, Texture} from '@luma.gl/core';

/** Values that a shader reads by index: a storage buffer on WebGPU, a texture on WebGL. */
export type DataTable = Buffer | Texture;

/**
 * Creates a table of `width` by `height` RGBA values.
 *
 * On WebGPU it is a storage buffer. Metal compiles a shader stage that uses any texture about
 * 60 ms slower, and most basemap pipelines read a table in the vertex stage. WebGL has no storage
 * buffers, so there it is a texture without filtering.
 */
export function createDataTable(
  device: Device,
  format: 'rgba32float' | 'rgba8unorm',
  width: number,
  height: number
): DataTable {
  if (device.type === 'webgpu') {
    return device.createBuffer({
      byteLength: width * height * (format === 'rgba32float' ? 16 : 4),
      usage: Buffer.STORAGE | Buffer.COPY_DST
    });
  }
  return device.createTexture({
    format,
    width,
    height,
    mipLevels: 1,
    // Float textures cannot be filtered without an extension; the shader reads exact texels.
    sampler: {minFilter: 'nearest', magFilter: 'nearest'}
  });
}

/** Writes all values of a table. */
export function writeDataTable(table: DataTable, values: Float32Array | Uint8Array): void {
  if ('writeData' in table) {
    table.writeData(values);
  } else {
    table.write(values);
  }
}
