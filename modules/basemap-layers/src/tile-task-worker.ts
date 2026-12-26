// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {initializeTaskWorker} from '@math.gl/tasks';
import {TileTask} from './tile-task';

// Decodes vector tiles, runs their style filters and triangulates their fills off the main thread.
void initializeTaskWorker(TileTask);
