// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineStyleEditTests} from './style-edit-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineStyleEditTests({
  deviceType: typeof __TEST_DEVICE__ === 'undefined' ? 'webgl' : __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter]
});
