// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineLayersAfterBuildingsTests} from './layers-after-buildings-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineLayersAfterBuildingsTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
