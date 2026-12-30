// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {SolidPolygonLayer} from '@deck.gl/layers';
import {webgl2Adapter} from '@luma.gl/core/webgl';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {test} from 'vitest';
import {createBackendRenderer} from '../../../modules/basemap-layers/test/backend-paint-tests';

declare const __TEST_DEVICE__: 'webgl' | 'webgpu';

const render = createBackendRenderer({
  deviceType: __TEST_DEVICE__,
  adapters: [webgl2Adapter, webgpuAdapter]
});

/** A layer whose draw makes an error of the GPU device. Its frame is complete. */
class DeviceErrorLayer extends SolidPolygonLayer {
  static override layerName = 'DeviceErrorLayer';

  override draw(options: any) {
    super.draw(options);
    const {device} = this.context;
    if (device.type === 'webgpu') {
      // WebGPU does not accept a buffer without a usage. The error arrives after the call.
      (device as any).handle.createBuffer({size: 4, usage: 0});
    } else {
      device.reportError(new Error('an error of the device'), this)();
    }
  }
}

test.fails(`${__TEST_DEVICE__}: an error of the GPU device fails a paint test`, async () => {
  await render([
    new DeviceErrorLayer({
      id: 'square',
      data: [{}],
      getPolygon: () => [[-40, -40], [40, -40], [40, 40], [-40, 40]],
      getFillColor: [255, 0, 0]
    })
  ]);
});
