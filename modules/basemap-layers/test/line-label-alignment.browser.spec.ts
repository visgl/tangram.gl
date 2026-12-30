// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {webgl2Adapter} from '@luma.gl/core/webgl';
import type {BackendPaintTestOptions} from './backend-paint-tests';
import {
  defineLineLabelAlignmentTerrainTests,
  defineLineLabelAlignmentTests
} from './line-label-alignment-tests';

const options: BackendPaintTestOptions = {deviceType: 'webgl', adapters: [webgl2Adapter]};
// The rendering suite runs these tests on WebGL and WebGPU too, without the test on a terrain.
defineLineLabelAlignmentTests(options);
defineLineLabelAlignmentTerrainTests(options);
