// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineLabelFeatureStateTests} from './label-feature-state-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineLabelFeatureStateTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
