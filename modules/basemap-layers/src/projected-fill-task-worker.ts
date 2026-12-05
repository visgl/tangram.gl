// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {initializeTaskWorker} from '@math.gl/tasks';
import {ProjectedFillTask} from './projected-fill-task';

// Converts and triangulates the fills of vector tiles in projected views off the main thread.
void initializeTaskWorker(ProjectedFillTask);
