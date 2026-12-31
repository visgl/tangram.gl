// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * A `sparse` vector source draws a missing tile from the nearest ancestor that exists, as MapLibre GL JS
 * draws it. Each case hides the recorded tiles of the higher zoom levels from both renderers, and
 * compares the pictures, the labels and the requests.
 */

import * as maplibregl from 'maplibre-gl';
import {expression, latest} from '@maplibre/maplibre-gl-style-spec';
import {afterEach, describe, expect, test} from 'vitest';
import {registerBasemapProtocol, unregisterBasemapProtocol} from '../../src/index';
import {writeComparison} from './comparison-output';
import {loadReferenceStyle, toFixtureUrl} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {renderMapLibreScene} from '../../../../dev/basemap-conformance/src/maplibre';
import {renderBasemapLayer} from './renderers';
import {VIEWPORT, type ReferenceScene} from './scenes';

const PROTOCOL = 'sparse-tiles';
const TILES = 'https://tiles.openfreemap.org/planet/20261004_113936_pt/{z}/{x}/{y}.pbf';

afterEach(() => {
  maplibregl.removeProtocol(PROTOCOL);
  unregisterBasemapProtocol(PROTOCOL);
});

/** A protocol that has the recorded tiles to `maxZoom`. The other tiles fail with a 404. */
function serveTiles(maxZoom: number): string[] {
  const requests: string[] = [];
  const loadTile = async ({url}: {url: string}) => {
    const tile = url.slice(`${PROTOCOL}://`.length);
    const [z, x, y] = tile.split('/');
    requests.push(tile);
    if (Number(z) <= maxZoom) {
      const path = TILES.replace('{z}', z).replace('{x}', x).replace('{y}', y);
      const response = await fetch(toFixtureUrl(path));
      // The test server answers for a file that it does not have with an HTML page.
      if (response.ok && !response.headers.get('content-type')?.includes('text/html')) {
        return {data: await response.arrayBuffer()};
      }
    }
    throw new maplibregl.AJAXError(404, 'Not Found', url, new Blob());
  };
  maplibregl.addProtocol(PROTOCOL, loadTile);
  registerBasemapProtocol(PROTOCOL, loadTile);
  return requests;
}

async function getStyle(source: object, globe: boolean): Promise<any> {
  const style = await loadReferenceStyle('ofm-positron');
  const {openmaptiles} = style.sources;
  delete openmaptiles.url;
  Object.assign(openmaptiles, {tiles: [`${PROTOCOL}://{z}/{x}/{y}`], maxzoom: 14}, source);
  style.layers = style.layers.filter(layer => layer.source === undefined || layer.source === 'openmaptiles');
  return globe ? {...style, projection: {type: 'globe'}} : style;
}

/** MapLibre GL JS without the `transformRequest` of the harness, which stops the URLs of a protocol. */
const maplibre = {
  ...maplibregl,
  Map: class extends maplibregl.Map {
    constructor({transformRequest: _, ...options}: maplibregl.MapOptions) {
      super(options);
    }
  }
};

const renderMapLibre = (style: object, scene: ReferenceScene) =>
  renderMapLibreScene({maplibregl: maplibre, styleSpec: {expression, latest}}, style, scene, VIEWPORT);

/** The share of the pixels whose colors differ by more than 8 of 255 in a channel. */
function getDifferentShare(pixels: Uint8ClampedArray, expected: Uint8ClampedArray): number {
  let count = 0;
  for (let at = 0; at < pixels.length; at += 4) {
    count += [0, 1, 2].some(channel => Math.abs(pixels[at + channel] - expected[at + channel]) > 8) ? 1 : 0;
  }
  return (4 * count) / pixels.length;
}

const CASES: {name: string; globe: boolean; scene: ReferenceScene; maxZoom: number}[] = [
  {
    name: 'a map, two zoom levels up',
    globe: false,
    scene: {id: 'sparse', style: 'ofm-positron', center: [-73.99, 40.735], zoom: 14.2},
    maxZoom: 12
  },
  {
    name: 'a globe, one zoom level up and more',
    globe: true,
    scene: {id: 'sparse', style: 'ofm-positron', center: [10, 12], zoom: 4.3},
    maxZoom: 3
  }
];

describe('a sparse vector source', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(CASES)('$name', async ({name, globe, scene, maxZoom}) => {
    const draw = async (source: object) => {
      const style = await getStyle(source, globe);
      const referenceRequests = serveTiles(maxZoom);
      const reference = await renderMapLibre(structuredClone(style), scene);
      const requests = serveTiles(maxZoom);
      const [longitude, latitude] = scene.center;
      const pixels = globe
        ? await renderGlobe(style, {longitude, latitude, zoom: scene.zoom})
        : (await renderBasemapLayer(style, scene)).pixels;
      return {
        pixels,
        reference: reference.pixels,
        problems: reference.problems,
        requests: [...requests],
        referenceRequests: [...referenceRequests],
        share: getDifferentShare(pixels, reference.pixels)
      };
    };
    const sparse = await draw({sparse: true});
    const missing = await draw({});
    // The control draws the same ancestors without `sparse`: the difference of the renderers.
    const control = await draw({maxzoom: maxZoom});
    const measured = {
      share: sparse.share,
      controlShare: control.share,
      shareWithoutSparse: getDifferentShare(missing.pixels, sparse.reference),
      requests: sparse.requests,
      referenceRequests: sparse.referenceRequests
    };
    await writeComparison(`sparse-source-${name}`, [sparse.reference, sparse.pixels, missing.pixels], measured);
    expect(sparse.problems).toEqual([]);
    // Without the ancestors, only the background draws.
    expect(measured.shareWithoutSparse).toBeGreaterThan(0.02);
    expect(sparse.share - control.share, JSON.stringify(measured)).toBeLessThan(
      measured.shareWithoutSparse / 20
    );

    // A draw requests each tile one time. MapLibre GL JS requests an ancestor for each missing tile.
    const distinct = new Set(sparse.requests);
    const drawCount = globe ? 1 : 2;
    expect(sparse.requests).toHaveLength(drawCount * distinct.size);
    expect(sparse.referenceRequests.length).toBeGreaterThan(new Set(sparse.referenceRequests).size);
    if (!globe) {
      // On a globe, the two renderers do not select the same tiles.
      expect([...distinct].sort()).toEqual([...new Set(sparse.referenceRequests)].sort());
    }
  }, 300_000);
});
