// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineTerrainDrawTests, defineTerrainPassTests} from './terrain-pass-tests';

// The rendering suite runs the first ones on WebGL and WebGPU too.
defineTerrainPassTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
defineTerrainDrawTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
