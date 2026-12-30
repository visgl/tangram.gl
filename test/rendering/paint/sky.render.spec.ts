// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {commands} from 'vitest/browser';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineSkyTests} from '../../../modules/basemap-layers/test/sky-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineSkyTests({
  deviceType: __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter],
  saveFrame: (name, image) => commands.saveRenderingArtifact(name, image)
});
