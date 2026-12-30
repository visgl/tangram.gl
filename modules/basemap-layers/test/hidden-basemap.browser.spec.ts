// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineHiddenBasemapSceneTests} from './hidden-basemap-tests';

// The rendering suite runs shorter tests of this module on WebGL and WebGPU.
defineHiddenBasemapSceneTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
