// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import {defineCircleSortKeyTests} from './circle-sort-key-tests';

// The rendering suite runs these tests on WebGL and WebGPU too.
defineCircleSortKeyTests({deviceType: 'webgl', adapters: [webgl2Adapter]});
