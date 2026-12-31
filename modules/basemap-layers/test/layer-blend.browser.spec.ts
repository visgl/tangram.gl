// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineLayerBlendTests} from './layer-blend-tests';

// The rendering suite runs these tests on WebGPU too.
defineLayerBlendTests({deviceType: 'webgl', adapters: [webgl2Adapter, webgpuAdapter]});
