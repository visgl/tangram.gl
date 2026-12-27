// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {initializeTaskWorker} from '@math.gl/tasks';
import {FillTask} from './fill-task';

// Triangulates the fills of vector tiles off the main thread.
void initializeTaskWorker(FillTask);
