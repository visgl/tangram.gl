// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineWaitingTilePaintTests} from '../../../modules/basemap-layers/test/waiting-tile-paint-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineWaitingTilePaintTests({deviceType: __TEST_DEVICE__, adapters: [webgl2Adapter, webgpuAdapter]});
