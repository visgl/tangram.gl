// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {Task} from '@math.gl/tasks';
import type {ProjectedFillInput} from './projected-fill-task';
import type {FillTaskResult} from './fill-task';

/** The projected worker entry used by the tile loader. Its processor lives in the worker. */
export const projectedFillWorkerTarget: Task<{input: ProjectedFillInput; output: FillTaskResult}> = {
  id: 'tangram-projected-fill-triangles',
  worker: {
    create: () =>
      new Worker(new URL('./projected-fill-task-worker.js', import.meta.url), {type: 'module'}),
    capabilities: {atomic: true, streaming: false}
  }
};
