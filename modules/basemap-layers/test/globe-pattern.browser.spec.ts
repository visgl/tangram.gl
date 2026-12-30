// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineGlobePatternTests} from './globe-pattern-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineGlobePatternTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
