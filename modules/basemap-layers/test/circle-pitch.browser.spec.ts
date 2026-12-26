// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineCirclePitchTests} from './circle-pitch-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineCirclePitchTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
