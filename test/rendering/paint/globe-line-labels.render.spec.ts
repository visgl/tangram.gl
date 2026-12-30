// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {commands} from 'vitest/browser';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineGlobeLineLabelTests} from '../../../modules/basemap-layers/test/globe-line-label-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

defineGlobeLineLabelTests({
  deviceType: __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter],
  saveFrame: (name, image) => commands.saveRenderingArtifact(name, image)
});
