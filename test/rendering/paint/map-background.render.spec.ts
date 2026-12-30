// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineMapBackgroundTests} from '../../../modules/basemap-layers/test/map-background-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineMapBackgroundTests({deviceType: __TEST_DEVICE__, adapters: [webgl2Adapter, webgpuAdapter]});
