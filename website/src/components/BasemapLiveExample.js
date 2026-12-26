// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {useEffect, useRef, useState} from 'react';
import {keepPageStill} from './example-wheel';

const EXAMPLES = {
  map: () => import('../../../examples/layers/basemap-layer-map-view/app')
    .then(module => module.mountBasemapLayerMapViewExample),
  split: () => import('../../../examples/basemap-layers/split-view/app')
    .then(module => module.mountBasemapSplitViewExample),
  'custom-projection': () => import('../../../examples/layers/basemap-layer-custom-projection/app')
    .then(module => module.mountBasemapCustomProjectionExample),
  'masked-by-data': () => import('../../../examples/layers/basemap-masked-by-data/app')
    .then(module => module.mountBasemapMaskedByDataExample),
  'draped-terrain': () => import('../../../examples/layers/basemap-draped-terrain/app')
    .then(module => module.mountBasemapDrapedTerrainExample),
  'native-crs-raster': () => import('../../../examples/layers/basemap-native-crs-raster/app')
    .then(module => module.mountBasemapNativeCrsRasterExample),
  'interleaved-picking': () => import('../../../examples/layers/basemap-interleaved-picking/app')
    .then(module => module.mountBasemapInterleavedPickingExample)
};

/** Mount the copied basemap examples directly in the documentation page. */
export default function BasemapLiveExample({split = false, example = split ? 'split' : 'map'}) {
  const host = useRef(null);
  const [error, setError] = useState(null);
  useEffect(() => keepPageStill(host.current), []);
  useEffect(() => {
    let cancelled = false;
    let dispose;
    setError(null);
    EXAMPLES[example]().then((mount) => {
      if (!cancelled && host.current) {
        dispose = mount(host.current);
      }
    }).catch((exception) => {
      if (!cancelled) setError(exception.message);
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, [example]);
  return (
    <div className="basemap-example-embed">
      <div ref={host} style={{position: 'absolute', inset: 0}} />
      {error ? <p role="alert">Unable to load example: {error}</p> : null}
    </div>
  );
}
