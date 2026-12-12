// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import type {RasterInfo, RasterPixels} from './raster-reader';
import type {RasterTint, RasterWindow} from './raster-window';

/** A message from the page to the raster worker. */
export type RasterRequest =
  | {type: 'create'; readerId: number; url: string; tint?: RasterTint}
  | {type: 'open'; readerId: number; requestId: number}
  | {type: 'read'; readerId: number; requestId: number; window: RasterWindow}
  | {type: 'abort'; requestId: number}
  | {type: 'finalize'; readerId: number};

/** A message from the raster worker to the page. */
export type RasterResponse =
  | {type: 'open'; requestId: number; info: RasterInfo}
  | {type: 'read'; requestId: number; pixels: RasterPixels}
  | {type: 'error'; requestId: number; message: string};
