// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {afterEach, beforeAll, describe, expect, test, vi} from 'vitest';
import {
  FirstPersonViewport,
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  LayerManager,
  type Viewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {BasemapLayer} from '../src/basemap-layer';
import type {SpriteAtlas} from '../src/sprite';

const device = new NullDevice({});

vi.mock('../src/sprite', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/sprite')>()),
  loadSpriteAtlases: async (): Promise<SpriteAtlas[]> => [
    {
      id: 'default',
      image: device.createTexture({width: 32, height: 32}) as any,
      mapping: {paper: {x: 0, y: 0, width: 32, height: 32, mask: false, pixelRatio: 1}}
    }
  ]
}));

/** Each kind of view, by its name. */
let viewports: Record<string, Viewport>;

const size = {width: 128, height: 128};
const center = {longitude: 9, latitude: 48};

beforeAll(async () => {
  const crs = await projectionEngine.getCRS('EPSG:32632');
  // Its units are degrees, as those of the map. At zoom 26, it shows as many degrees as the map.
  const degrees = await projectionEngine.getCRS(
    `+proj=eqc +lat_ts=0 +lon_0=0 +a=${180 / Math.PI} +b=${180 / Math.PI} +units=m +no_defs`
  );
  viewports = {
    map: new WebMercatorViewport({...size, ...center, zoom: 10}),
    globe: new GlobeViewport({...size, ...center, zoom: 1}),
    projected: new CustomProjectionViewport({...size, crs, center: [9, 48, 0], zoom: 10}),
    'projected in degrees': new CustomProjectionViewport({...size, crs: degrees, center: [9, 48, 0], zoom: 26}),
    'first-person': new FirstPersonViewport({...size, ...center, position: [0, 0, 100], pitch: 10})
  };
});

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
});

/** Draws a style with backgrounds in each view in turn. Returns the errors, and what the last view draws. */
async function drawInViews(names: string[], backgrounds: Record<string, unknown>[]) {
  const errors: string[] = [];
  manager = new LayerManager(device, {viewport: viewports[names[0]]});
  manager.setProps({onError: (error: Error) => errors.push(error.message)});
  const style: any = {
    version: 8,
    sources: {},
    sprite: 'https://sprites.test/sprite',
    layers: backgrounds.map(layer => ({id: 'background', type: 'background', ...layer}))
  };
  for (const name of names) {
    manager.activateViewport(viewports[name]);
    for (const layer of manager.getLayers()) layer.activateViewport(viewports[name]);
    manager.setLayers([new BasemapLayer({id: 'basemap', style})]);
    // The style and its sprite load, then each change of the state updates the layers.
    for (let i = 0; i < 10; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      while (manager.needsUpdate()) manager.updateLayers();
    }
  }
  const layers = manager
    .getLayers()
    .filter((layer): layer is SolidPolygonLayer => layer instanceof SolidPolygonLayer)
    // The cap has one shape and one color in each view of a globe.
    .filter(layer => !layer.id.endsWith('north-pole'))
    .map(layer => {
      // A layer that failed has no attributes.
      const attribute = layer.getAttributeManager()?.getAttributes().vertexPositions;
      const vertexCount = (layer.state as any).polygonTesselator?.instanceCount ?? 0;
      // The array of a layer that drew more vertices stays longer.
      const positions = (attribute?.value as Float64Array | null)?.subarray(0, vertexCount * 3);
      return {
        id: layer.id,
        type: `${layer.parent?.constructor.name} ${layer.constructor.name}`,
        data: layer.props.data,
        coordinateSystem: layer.props.coordinateSystem,
        color: layer.props.getFillColor,
        patternScale: (layer.props as any).getFillPatternScale,
        positions: `${Array.from(positions ?? [])}`,
        isDoublePrecision: attribute?.settings.fp64
      };
    });
  return {errors, layers};
}

describe('a background when the view changes', () => {
  const names = ['map', 'globe', 'projected', 'projected in degrees', 'first-person'];
  const changes = names.flatMap(from => names.filter(to => to !== from).map(to => [from, to]));

  test.each(changes)('of a color, from %s to %s', async (from, to) => {
    const backgrounds = [{paint: {'background-color': '#123456'}}];
    const expected = await drawInViews([to], backgrounds);
    expect(expected.errors).toEqual([]);
    expect(expected.layers).toHaveLength(1);
    expect(await drawInViews([from, to], backgrounds)).toEqual(expected);
  });

  test.each(changes)('of a pattern, from %s to %s', async (from, to) => {
    const backgrounds = [{paint: {'background-pattern': 'paper'}}];
    const expected = await drawInViews([to], backgrounds);
    expect(expected.errors).toEqual([]);
    expect(expected.layers).toHaveLength(1);
    expect(expected.layers[0].patternScale).toBeGreaterThan(0);
    expect(await drawInViews([from, to], backgrounds)).toEqual(expected);
  });

  test('an id that ends as that of a projected background is another layer', async () => {
    // The style zoom of the projected view is 9.4, and that of the map 10.
    const backgrounds = [
      {id: 'land', maxzoom: 9.9},
      {id: 'land-projected', minzoom: 9.9}
    ];
    const expected = await drawInViews(['map'], backgrounds);
    expect(expected.layers).toHaveLength(1);
    expect(await drawInViews(['projected', 'map'], backgrounds)).toEqual(expected);
  });
});
