// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineFormatImageTests} from './format-image-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

// The rendering suite runs the tests on a map on WebGL and WebGPU too.
defineFormatImageTests({
  deviceType: typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter]
});
