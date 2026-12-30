// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
import {afterEach, describe, expect, test} from 'vitest';
import {
  FirstPersonViewport,
  _GlobeViewport as GlobeViewport,
  LayerManager,
  WebMercatorViewport,
  type Layer,
  type Viewport
} from '@deck.gl/core';
import {tile2DDeckAdapter} from '@deck.gl/geo-layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {BasemapLayer} from '../src/basemap-layer';
import {isExtrusionTileInCullRect} from '../src/extrusion-heights';
import {getBasemapLayers, StyledMVTLayer} from '../src/globe-layers';

// Two rows of tiles meet at the equator: 16383 in the north and 16384 in the south.
const LONGITUDE = 0.005;
const VIEW = {width: 1024, height: 1024, longitude: LONGITUDE, latitude: 0, zoom: 15, pitch: 60};
/** The ground at the lower edge of this view is 1 pixel to the north of the equator. */
const NORTHERN_VIEWPORT = new WebMercatorViewport({...VIEW, latitude: 0.01395});

function square(latitude: number) {
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]];
  const ring = corners.map(([x, y]) => [LONGITUDE + x * 0.0003, latitude + y * 0.0003]);
  return {type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [ring]}};
}

/** A square in each row of tiles. */
const DATA = {type: 'geojson', data: {type: 'FeatureCollection', features: [square(-0.0005), square(0.001)]}};
const GROUND = {id: 'ground', type: 'fill', source: 'data'};
/** The layers of `data` before and after this one are two tile layers. */
const OTHER = {id: 'other', type: 'line', source: 'other'};
const BUILDINGS = {id: 'buildings', type: 'fill-extrusion', source: 'data', paint: {'fill-extrusion-height': 150}};

let manager: LayerManager | null = null;

afterEach(() => {
  manager?.setLayers([]);
  manager?.finalize();
  manager = null;
});

async function updateLayers() {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
    while (manager!.needsUpdate()) {
      manager!.updateLayers();
    }
  }
}

async function setStyleLayers(layers: object[], viewport: Viewport = NORTHERN_VIEWPORT) {
  manager ??= new LayerManager(new NullDevice({}), {viewport});
  const style = {version: 8, sources: {data: DATA, other: DATA}, layers};
  manager.setLayers([new BasemapLayer({id: 'basemap', pickable: true, style} as any)]);
  await updateLayers();
}

describe('the tiles of a source with extrusions', () => {
  /** The tiles that each tile layer selects. */
  function getSelectedTiles(): {x: number; y: number; z: number}[][] {
    return manager!
      .getLayers()
      .filter(layer => layer instanceof StyledMVTLayer)
      .map(layer => {
        const [view] = layer.state.tilesetViews.values();
        return view.selectedTiles!.map(tile => tile.index);
      });
  }

  /** The southern row of the tiles that each tile layer selects. */
  function getLastRows(): number[] {
    return getSelectedTiles().map(tiles => Math.max(...tiles.map(({y}) => y)));
  }

  test('are the same in all tile layers of the source', async () => {
    // Above a pitch of 60 degrees, a height also changes the zoom levels of the tiles.
    const viewport = new WebMercatorViewport({...VIEW, latitude: 0.009, pitch: 65});
    await setStyleLayers([GROUND, OTHER, BUILDINGS], viewport);
    const [ground, other, buildings] = getSelectedTiles();
    expect(ground).toEqual(buildings);
    expect(ground).not.toEqual(other);
  });

  test('are selected again at the `minzoom` of the extrusions', async () => {
    const getViewport = (zoom: number) => new WebMercatorViewport({...VIEW, latitude: 0.01395, zoom});
    await setStyleLayers([GROUND, {...BUILDINGS, minzoom: 15.25}], getViewport(15.2));
    expect(getLastRows()).toEqual([16383]);
    const viewport = getViewport(15.3);
    manager!.activateViewport(viewport);
    for (const layer of manager!.getLayers()) layer.activateViewport(viewport);
    await updateLayers();
    expect(getLastRows()).toEqual([16384]);
  });

  test('are selected again after a style edit, in a still view', async () => {
    await setStyleLayers([GROUND]);
    expect(getLastRows()).toEqual([16383]);
    await setStyleLayers([GROUND, BUILDINGS]);
    expect(getLastRows()).toEqual([16384]);
    await setStyleLayers([GROUND, {...BUILDINGS, layout: {visibility: 'none'}}]);
    expect(getLastRows()).toEqual([16383]);
  });

  test('are the same in the tileset that `getBasemapLayers` makes', () => {
    const styleDefinition: any = {version: 8, sources: {data: DATA, other: {...DATA}}, layers: [GROUND, OTHER, BUILDINGS]};
    const rows = getBasemapLayers({styleDefinition}).map((layer: any) => {
      const indices: {y: number}[] = layer.props.data.getTileIndices({viewState: NORTHERN_VIEWPORT});
      return Math.max(...indices.map(({y}) => y));
    });
    expect(rows).toEqual([16384, 16383, 16384]);
  });
});

describe('a pick reads', () => {
  /** The rows of the tiles that a pick reads, for each kind of sublayer. */
  function getPickedRows(viewport: Viewport, cullRect: object) {
    const context = {viewport, isPicking: true, renderPass: 'picking:query', cullRect};
    const tileLayers = new Set(manager!.getLayers().map(layer => layer.parent as Layer<any>));
    const read = [...tileLayers].filter(
      layer => layer?.props.tile && (layer.parent as any).filterSubLayer({...context, layer})
    );
    const getRows = (isExtruded: boolean) =>
      read
        .filter(({props}) => props.extruded === isExtruded)
        .map(({props}) => props.tile.index.y)
        .sort();
    return {flat: getRows(false), extruded: getRows(true)};
  }

  test('the extrusions that can cover the pixel, and the flat layers at its ground', async () => {
    const viewport = new WebMercatorViewport(VIEW);
    await setStyleLayers([GROUND, OTHER, BUILDINGS], viewport);
    // The roof of the southern building, over the ground of the northern tile.
    const [x, y] = viewport.project([LONGITUDE, -0.0005, 150]);
    expect(viewport.unproject([x, y])[1]).toBeGreaterThan(0);
    // `GROUND` and `OTHER` are flat.
    expect(getPickedRows(viewport, {x, y, width: 1, height: 1})).toEqual({
      flat: [16383, 16383],
      extruded: [16383, 16384]
    });
  });

  test('the extrusions of a view with the horizon', async () => {
    const viewport = new WebMercatorViewport({...VIEW, pitch: 85});
    await setStyleLayers([BUILDINGS], viewport);
    const {width, height} = viewport;
    expect(getPickedRows(viewport, {x: 0, y: 0, width, height}).extruded).toEqual([16383, 16384]);
  });
});

describe('isExtrusionTileInCullRect', () => {
  const PLACE = {width: 512, height: 512, longitude: 10, latitude: 45};

  /** The tiles that a view selects for extrusions, and those that the pick of a pixel can read. */
  function getTiles(viewport: Viewport) {
    const context = {viewState: viewport, tileSize: 512, zoomOffset: 0, zRange: [0, 500] as [number, number]};
    const tiles = tile2DDeckAdapter
      .getTileIndices(context)
      .map(index => tile2DDeckAdapter.getTileBoundingBox(context, index) as any);
    const getTilesAt = ([x, y]: number[]) =>
      tiles.filter(tile => isExtrusionTileInCullRect(viewport, {x: x - 0.5, y: y - 0.5, width: 1, height: 1}, tile));
    return {tiles, getTilesAt};
  }

  test.each<{name: string; viewport: Viewport}>([
    {name: 'a map', viewport: new WebMercatorViewport({...PLACE, zoom: 15})},
    {name: 'a pitched map', viewport: new WebMercatorViewport({...PLACE, zoom: 15, pitch: 60, bearing: 30})},
    // The camera is lower than the greatest height.
    {name: 'a near map', viewport: new WebMercatorViewport({...PLACE, zoom: 18, pitch: 60, bearing: 30})},
    {name: 'a map with the horizon', viewport: new WebMercatorViewport({...PLACE, zoom: 15, pitch: 80})},
    {name: 'a repeated map', viewport: new WebMercatorViewport({...PLACE, longitude: 179, zoom: 3, repeat: true})},
    {name: 'a globe', viewport: new GlobeViewport({...PLACE, zoom: 14})},
    {name: 'a globe with large tiles', viewport: new GlobeViewport({...PLACE, zoom: 1})},
    {name: 'a first-person view', viewport: new FirstPersonViewport({...PLACE, position: [0, 0, 300], pitch: 20, far: 1e5})}
  ])('keeps each tile with an extrusion at the pixel, on $name', ({viewport}) => {
    const {tiles, getTilesAt} = getTiles(viewport);
    const testedHeights: number[] = [];
    for (const tile of tiles) {
      for (let sample = 0; sample < 36; sample++) {
        const longitude = tile.west + ((tile.east - tile.west) * (sample % 3)) / 2;
        const latitude = tile.south + ((tile.north - tile.south) * (Math.floor(sample / 3) % 3)) / 2;
        const height = [0, 40, 250, 500][Math.floor(sample / 9)];
        for (const view of (viewport as any).subViewports || [viewport]) {
          const [x, y, depth] = view.project([longitude, latitude, height]);
          if (Math.abs(depth) < 1 && x >= 0 && x <= 512 && y >= 0 && y <= 512) {
            testedHeights.push(height);
            expect(getTilesAt([x, y]), `${[longitude, latitude, height]} at ${[x, y]}`).toContain(tile);
          }
        }
      }
    }
    expect(testedHeights.length).toBeGreaterThan(10);
    // Each view has samples above the ground.
    expect(Math.max(...testedHeights)).toBeGreaterThan(0);
  });

  test.each([
    {name: 'a pitched map', view: {zoom: 15, pitch: 60}, pixel: [256, 256], most: 3},
    {name: 'a map with the horizon', view: {zoom: 15, pitch: 80}, pixel: [256, 256], most: 3},
    {name: 'the sky', view: {zoom: 15, pitch: 80}, pixel: [20, 10], most: 4}
  ])('culls the tiles away from the pixel, on $name', ({view, pixel, most}) => {
    const {tiles, getTilesAt} = getTiles(new WebMercatorViewport({...PLACE, ...view}));
    expect(tiles.length).toBeGreaterThanOrEqual(10);
    expect(getTilesAt(pixel).length).toBeLessThanOrEqual(most);
  });
});
