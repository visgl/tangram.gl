// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {commands} from 'vitest/browser';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {defineFormatImageTests} from '../../../modules/basemap-layers/test/format-image-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

// Most tests only on a map, to save time: at a point, the images have the same shaders on a globe.
defineFormatImageTests(
  {
    deviceType: __TEST_DEVICE__,
    adapters: [webgl2Adapter, webgpuAdapter],
    saveFrame: (name, image) => commands.saveRenderingArtifact(name, image)
  },
  ['map']
);
