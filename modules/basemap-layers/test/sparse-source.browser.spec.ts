// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineSparseSourceTests} from './sparse-source-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineSparseSourceTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
