// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineLabelTileTests} from './label-tile-tests';

// The rendering suite also runs these tests on WebGPU.
defineLabelTileTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
