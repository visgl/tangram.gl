// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Buffer} from '@luma.gl/core';
import {expect, test, vi} from 'vitest';
import {createDataTable, writeDataTable} from '../src/data-table';
import {createLineDashWGSL} from '../src/line-style-wgsl';
import {LabelPlacementExtension} from '../src/label-placement';
import {ZoomPaintExtension} from '../src/zoom-paint-extension';

function fakeDevice(type: string) {
  const buffer = {write: vi.fn()};
  const texture = {writeData: vi.fn()};
  return {type, buffer, texture, createBuffer: vi.fn(() => buffer), createTexture: vi.fn(() => texture)};
}

test('a data table is a storage buffer on WebGPU and a texture on WebGL', () => {
  const values = new Float32Array(64 * 4 * 4);
  const webgpu = fakeDevice('webgpu');
  const buffer = createDataTable(webgpu as any, 'rgba32float', 64, 4);
  expect(webgpu.createBuffer).toHaveBeenCalledWith({
    byteLength: values.byteLength,
    usage: Buffer.STORAGE | Buffer.COPY_DST
  });
  writeDataTable(buffer, values);
  expect(webgpu.buffer.write).toHaveBeenCalledWith(values);
  expect(webgpu.createTexture).not.toHaveBeenCalled();
  createDataTable(webgpu as any, 'rgba8unorm', 1024, 2);
  expect(webgpu.createBuffer).toHaveBeenLastCalledWith(expect.objectContaining({byteLength: 8192}));

  const webgl = fakeDevice('webgl');
  const texture = createDataTable(webgl as any, 'rgba32float', 64, 4);
  expect(webgl.createTexture).toHaveBeenCalledWith(
    expect.objectContaining({format: 'rgba32float', width: 64, height: 4})
  );
  writeDataTable(texture, values);
  expect(webgl.texture.writeData).toHaveBeenCalledWith(values);
  expect(webgl.createBuffer).not.toHaveBeenCalled();
});

test('the WebGPU shader code of the data tables uses no texture', () => {
  const context = {device: {type: 'webgpu'}};
  const sources: string[] = [JSON.stringify(createLineDashWGSL(17, 4096))];
  for (const state of [{pathTesselator: {}}, {polygonTesselator: {}}]) {
    for (const options of [{}, {composite: true}, {composite: true, packedPath: true}]) {
      const extension = new ZoomPaintExtension(options);
      sources.push(JSON.stringify(extension.getShaders.call({state, context, props: {}} as any, extension)));
    }
  }
  const labels = new LabelPlacementExtension();
  const layer = {context, getAttributeManager: () => ({})};
  sources.push(JSON.stringify(labels.getShaders.call(layer as any, labels)));
  for (const source of sources) {
    expect(source).toContain('var<storage, read>');
    expect(source).not.toMatch(/texture/i);
  }
});
