// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// The lines and fill outlines of a vector tile in a projected view (deck.gl's
// `_CustomProjectionView`) draw the densified longitude/latitude paths of
// `getTileFeaturesInLngLat`. deck.gl converts each position to the view's coordinate reference
// system on the CPU. The projected worker does the same, and the paths that the layers draw from
// its positions must be those of the main thread.
import {_CustomProjectionViewport as CustomProjectionViewport} from '@deck.gl/core';
import {PathLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {Matrix4} from '@math.gl/core/matrix';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {beforeAll, describe, expect, test} from 'vitest';
import {getFillProjection} from '../src/fill-projection';
import {flattenFillPolygons} from '../src/fill-triangles';
import {LineGradientExtension} from '../src/line-gradient-extension';
import {ProjectedFillTask} from '../src/projected-fill-task';
import {
  flattenPaths,
  getPathPositionData,
  getTilePaths,
  setProjectedPaths,
  type ProjectedPaths
} from '../src/path-positions';
import {getBasemapLayers} from '../src/index.ts';
import {getTileFeaturesInLngLat} from '../src/projected-tile-data';

const UTM_32N =
  '+proj=tmerc +lat_0=0 +lon_0=9 +k=0.9996 +x_0=500000 +y_0=0 +datum=WGS84 +units=m +no_defs';
/** NSIDC Sea Ice Polar Stereographic North (EPSG:3413). */
const POLAR_STEREOGRAPHIC =
  '+proj=stere +lat_0=90 +lat_ts=70 +lon_0=-45 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs';

type TileIndex = {x: number; y: number; z: number};

/** A view of each projection, with a tile in it: southern Norway, and Greenland. */
const VIEWS: {title: string; crs: string; center: number[]; zoom: number; tile: TileIndex}[] = [
  {title: 'UTM zone 32N', crs: UTM_32N, center: [10, 61, 0], zoom: 8, tile: {x: 135, y: 72, z: 8}},
  {
    title: 'a polar stereographic projection',
    crs: POLAR_STEREOGRAPHIC,
    center: [-40, 75, 0],
    zoom: 5,
    tile: {x: 24, y: 7, z: 6}
  }
];

/** A closed square ring with its lower-left corner at (x, y), in thousandths of the tile. */
function square(x: number, y: number, size: number): number[][] {
  const s = (value: number) => value / 1000;
  return [
    [s(x), s(y)],
    [s(x + size), s(y)],
    [s(x + size), s(y + size)],
    [s(x), s(y + size)],
    [s(x), s(y)]
  ];
}

/** An open line across the tile, with a long step that `getTileFeaturesInLngLat` divides. */
const line = [
  [0.05, 0.1],
  [0.9, 0.15],
  [0.92, 0.6],
  [0.3, 0.95]
];

/** Tile-local features of the source layer `road` and `park`. */
function getFeatures() {
  return [
    {layerName: 'road', geometry: {type: 'LineString', coordinates: line}},
    {
      layerName: 'road',
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [0.1, 0.5],
            [0.2, 0.52]
          ],
          // A path with a single position draws nothing.
          [[0.4, 0.4]],
          square(600, 100, 200)
        ]
      }
    },
    {
      layerName: 'park',
      geometry: {type: 'Polygon', coordinates: [square(0, 0, 1000), square(100, 100, 300)]}
    },
    {
      layerName: 'park',
      geometry: {
        type: 'MultiPolygon',
        coordinates: [[square(500, 500, 300)], [square(850, 850, 100).slice(0, 4)]]
      }
    }
  ].map(({layerName, geometry}, id) => ({type: 'Feature', id, geometry, properties: {layerName}}));
}

const viewports = new Map<string, any>();

beforeAll(async () => {
  for (const {crs, center, zoom} of VIEWS) {
    const resolved = await projectionEngine.getCRS(crs);
    viewports.set(
      crs,
      new CustomProjectionViewport({crs: resolved, center, zoom, width: 800, height: 600} as any)
    );
  }
});

/** A device that reports WebGL, on which a path draws the worker's positions. */
function createDevice() {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  return device;
}

/** What a path layer's tesselator holds: its positions, segment types and path starts. */
function getTesselation(layer: any) {
  const tesselator = layer.state.pathTesselator;
  return {
    positions: Array.from(tesselator.get('positions') as Float64Array).slice(
      0,
      tesselator.instanceCount * 3
    ),
    segmentTypes: Array.from(tesselator.get('segmentTypes') as ArrayLike<number>).slice(
      0,
      tesselator.instanceCount
    ),
    vertexStarts: Array.from(tesselator.vertexStarts as ArrayLike<number>)
  };
}

/** What `read` returns of a `PathLayer` with `props`, in a viewport. */
function readPathLayer<T>(props: Record<string, unknown>, viewport: any, read: (layer: any) => T): T {
  const device = createDevice();
  let result: T | undefined;
  try {
    testLayer({
      Layer: PathLayer as any,
      device,
      viewport,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: 'tesselates the paths',
          props: {coordinateOrigin: [0, 0, 0], modelMatrix: new Matrix4(), ...props},
          onAfterUpdate: ({layer}: {layer: any}) => {
            result = read(layer);
          }
        }
      ]
    });
  } finally {
    device.destroy();
  }
  return result!;
}

/** The tesselation of a `PathLayer` with `props`, in a viewport. */
function getPathTesselation(props: Record<string, unknown>, viewport: any) {
  return readPathLayer(props, viewport, getTesselation);
}

/** The `line-progress` at the start and the end of each segment. */
function getSegmentProgress(layer: any): number[] {
  const {value, size} = layer.getAttributeManager().getAttributes().instanceLineProgress;
  return Array.from(value.subarray(0, layer.getNumInstances() * size));
}

/** Runs the projected task as the worker runs it, on a copy of its input, for paths only. */
async function projectInWorker(paths: number[][][], viewport: any): Promise<ProjectedPaths> {
  const input = {
    ...flattenFillPolygons([]),
    projection: getFillProjection(viewport)!,
    paths: flattenPaths(paths)
  };
  const result = await ProjectedFillTask.process(structuredClone(input));
  if ('error' in result) {
    throw new Error(result.error);
  }
  return result.paths!;
}

/** The rows of `GeoJsonLayer` path sublayers for paths. */
function getRows(paths: number[][][]) {
  return paths.map((coordinates, index) => ({
    geometry: {type: 'LineString', coordinates},
    __source: {index, object: {id: index}}
  }));
}

describe('getTilePaths', () => {
  test('lists the lines and rings of the path source layers', () => {
    const features = getFeatures();
    const paths = getTilePaths(features, new Set(['road']));
    expect(paths).toHaveLength(4);
    expect(paths[0]).toBe(features[0].geometry.coordinates);
    expect(getTilePaths(features, new Set(['park']))).toHaveLength(4);
    expect(getTilePaths(features, null)).toHaveLength(8);
    expect(getTilePaths([{geometry: {type: 'Point', coordinates: [0, 0]}}], null)).toEqual([]);
  });
});

describe('the projected task for paths', () => {
  for (const view of VIEWS) {
    test(`converts paths as PathLayer does on the main thread in ${view.title}`, async () => {
      const viewport = viewports.get(view.crs);
      const paths = getTilePaths(getTileFeaturesInLngLat(getFeatures(), view.tile), null);
      const main = getPathTesselation(
        {data: getRows(paths), getPath: (row: any) => row.geometry.coordinates, coordinateSystem: 'lnglat'},
        viewport
      );
      expect(main.positions.length).toBeGreaterThan(0);
      const projected = await projectInWorker(paths, viewport);
      expect(projected.projection).toBe(viewport.crs.signature);
      setProjectedPaths(paths, projected);
      const data = getPathPositionData(getRows(paths), viewport.crs.signature)!;
      expect(data).not.toBeNull();
      const binary = getPathTesselation(
        {data, getPath: (row: any) => row.geometry.coordinates, coordinateSystem: viewport.crs.signature},
        viewport
      );
      expect(binary).toEqual(main);
    });

    test(`measures the segments of a line as on the main thread in ${view.title}`, async () => {
      const viewport = viewports.get(view.crs);
      const paths = getTilePaths(getTileFeaturesInLngLat(getFeatures(), view.tile), null);
      const props = {
        getPath: (row: any) => row.geometry.coordinates,
        extensions: [new LineGradientExtension()],
        getLineClip: [0, 1]
      };
      const main = readPathLayer(
        {...props, data: getRows(paths), coordinateSystem: 'lnglat'}, viewport, getSegmentProgress
      );
      setProjectedPaths(paths, await projectInWorker(paths, viewport));
      const data = getPathPositionData(getRows(paths), viewport.crs.signature)!;
      const worker = readPathLayer(
        {...props, data, coordinateSystem: viewport.crs.signature}, viewport, getSegmentProgress
      );
      // The first line has a long, a middle and a long segment: 0.85, 0.45 and 0.71 of the tile.
      const corner = main.findIndex(progress => Math.abs(progress - 0.423) < 0.001);
      expect(corner).toBeGreaterThan(0);
      expect(worker).toHaveLength(main.length);
      worker.forEach((progress, index) => expect(progress).toBeCloseTo(main[index], 6));
    });
  }

  test('keeps the paths of the projection that the rows are drawn in only', async () => {
    const viewport = viewports.get(UTM_32N);
    const paths = getTilePaths(getTileFeaturesInLngLat(getFeatures(), VIEWS[0].tile), null);
    setProjectedPaths(paths, await projectInWorker(paths, viewport));
    expect(getPathPositionData(getRows(paths), viewport.crs.signature)).not.toBeNull();
    expect(getPathPositionData(getRows(paths), 'EPSG:3857')).toBeNull();
    expect(getPathPositionData([...getRows(paths), ...getRows([[[1, 2]]])], viewport.crs.signature))
      .toBeNull();
    expect(getPathPositionData([], viewport.crs.signature)).toBeNull();
  });
});

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};

/**
 * Initializes a style layer's tile sublayer for tile-local `features` in a projected view, as
 * `renderProjectedSubLayers` draws it; returns its path sublayers, by sublayer id suffix, after
 * each update.
 */
function initializeProjectedPaths(
  features: unknown[],
  styleLayer: Record<string, unknown>,
  view: (typeof VIEWS)[number],
  nextView?: (typeof VIEWS)[number]
): Record<string, {props: any; tesselation: ReturnType<typeof getTesselation>}>[] {
  const viewport = viewports.get(view.crs);
  const nextViewport = nextView
    ? new CustomProjectionViewport({
        crs: viewports.get(nextView.crs).crs,
        center: view.center,
        zoom: view.zoom,
        width: 800,
        height: 600
      } as any)
    : null;
  const vectorLayer: any = getBasemapLayers({
    idPrefix: 'test',
    mode: 'map',
    projected: true,
    zoom: view.tile.z,
    styleDefinition: {version: 8, sources: SOURCES, layers: [{...styleLayer, source: 'tiles'}]} as any
  }).find(layer => layer.id === 'test-tiles');
  const [layer] = [
    vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: getTileFeaturesInLngLat(features as any[], view.tile),
      tile: {index: view.tile}
    })
  ].flat(3);
  const device = createDevice();
  const updates: Record<string, {props: any; tesselation: ReturnType<typeof getTesselation>}>[] = [];
  /** Records the path sublayers after an update. */
  const onAfterUpdate = ({subLayers}: {subLayers: any[]}) => {
    const paths: (typeof updates)[number] = {};
    for (const sublayer of subLayers) {
      const suffix = ['linestrings', 'polygons-stroke'].find(id => sublayer.id.includes(`-${id}`));
      if (suffix && sublayer.state.pathTesselator) {
        paths[suffix] = {props: sublayer.props, tesselation: getTesselation(sublayer)};
      }
    }
    updates.push(paths);
  };
  try {
    testLayer({
      Layer: layer.constructor,
      device,
      viewport,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: 'initializes the paths',
          props: {
            ...layer.props,
            extensions: layer.props.extensions ?? [],
            data: layer.props.data,
            coordinateOrigin: [0, 0, 0],
            coordinateSystem: 'lnglat',
            modelMatrix: new Matrix4(),
            opacity: 1,
            visible: true
          },
          onAfterUpdate
        },
        ...(nextViewport
          ? [
              {
                title: 'changes only the projection of the view',
                viewport: nextViewport,
                onBeforeUpdate: ({layer: current}: {layer: any}) => {
                  current.activateViewport(nextViewport);
                  expect(current.needsUpdate()).toBe(true);
                },
                onAfterUpdate
              }
            ]
          : [])
      ]
    });
  } finally {
    device.destroy();
  }
  return updates;
}

/** Converts the paths of the features in the worker task, for a view. */
async function project(features: any[], view: (typeof VIEWS)[number]) {
  const paths = getTilePaths(getTileFeaturesInLngLat(features, view.tile), null);
  setProjectedPaths(paths, await projectInWorker(paths, viewports.get(view.crs)));
}

const LINE = {id: 'road', type: 'line', 'source-layer': 'road', paint: {'line-color': '#f00'}};
const PARK_LINE = {id: 'park-line', type: 'line', 'source-layer': 'park', paint: {'line-width': 2}};
const FILL = {id: 'park', type: 'fill', 'source-layer': 'park', paint: {'fill-color': '#0f0'}};

describe('path sublayers in a projected view', () => {
  for (const view of VIEWS) {
    for (const [title, styleLayer, sublayer] of [
      ['a line', LINE, 'linestrings'],
      ['a line of polygons', PARK_LINE, 'polygons-stroke'],
      ['a fill outline', FILL, 'polygons-stroke']
    ] as const) {
      test(`draws ${title} from the worker positions in ${view.title}`, async () => {
        const features = getFeatures();
        await project(features, view);
        const [worker] = initializeProjectedPaths(features, styleLayer, view);
        const [main] = initializeProjectedPaths(getFeatures(), styleLayer, view);
        const signature = viewports.get(view.crs).crs.signature;
        expect(worker[sublayer].props.data.attributes.getPath.size).toBe(3);
        expect(worker[sublayer].props.coordinateSystem).toBe(signature);
        expect(main[sublayer].props.data.attributes).toBeUndefined();
        expect(main[sublayer].props.coordinateSystem).toBe('lnglat');
        expect(main[sublayer].tesselation.positions.length).toBeGreaterThan(0);
        expect(worker[sublayer].tesselation).toEqual(main[sublayer].tesselation);
      });
    }
  }

  test('draws the rows on the main thread with the positions of another projection', async () => {
    const features = getFeatures();
    await project(features, {...VIEWS[1], tile: VIEWS[0].tile});
    const [paths] = initializeProjectedPaths(features, LINE, VIEWS[0]);
    expect(paths.linestrings.props.data.attributes).toBeUndefined();
    expect(paths.linestrings.props.coordinateSystem).toBe('lnglat');
  });

  test('draws the rows on the main thread when the view changes its projection', async () => {
    const features = getFeatures();
    await project(features, VIEWS[0]);
    const [paths, next] = initializeProjectedPaths(features, FILL, VIEWS[0], VIEWS[1]);
    expect(paths['polygons-stroke'].props.data.attributes).toBeDefined();
    expect(next['polygons-stroke'].props.data.attributes).toBeUndefined();
    expect(next['polygons-stroke'].props.data).toHaveLength(
      paths['polygons-stroke'].props.data.length
    );
    expect(next['polygons-stroke'].props.coordinateSystem).toBe('lnglat');
    expect(next['polygons-stroke'].tesselation.positions.length).toBeGreaterThan(0);
  });
});
