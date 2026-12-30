// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineRasterPixelGridTests} from './raster-pixel-grid-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineRasterPixelGridTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
