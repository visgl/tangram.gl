// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {commands} from 'vitest/browser';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineLabelHaloTests} from '../../../modules/basemap-layers/test/label-halo-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineLabelHaloTests({
  deviceType: __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter],
  saveFrame: (name, image) => commands.saveRenderingArtifact(name, image)
});
