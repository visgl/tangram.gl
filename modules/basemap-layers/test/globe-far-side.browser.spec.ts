// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineGlobeFarSideTests} from './globe-far-side-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineGlobeFarSideTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
