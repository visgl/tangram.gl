// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/* eslint-disable import/no-extraneous-dependencies */
// A fill of a vector tile in a projected view (deck.gl's `_CustomProjectionView`) draws the
// densified longitude/latitude rings of `getTileFeaturesInLngLat`. deck.gl converts them to the
// view's coordinate reference system and triangulates them there. The worker does the same, and
// its positions and triangles must be those of the main thread.
import {_CustomProjectionViewport as CustomProjectionViewport} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {testLayer} from '@deck.gl/test-utils/vitest';
import {NullDevice} from '@luma.gl/core/test-utils';
import {Matrix4} from '@math.gl/core/matrix';
import {FullProjectionEngine, projectionEngine} from '@math.gl/geospatial/projection';
import {beforeAll, describe, expect, test} from 'vitest';
import {FillTask} from '../src/fill-task';
import {getFillProjection} from '../src/fill-projection';
import {ProjectedFillTask} from '../src/projected-fill-task';
import {getFillRings, MAX_FILL_RINGS} from '../src/fill-rings';
import {
  flattenFillPolygons,
  getFillPolygonData,
  getTileFillPolygons,
  setFillTriangles,
  triangulateFillPolygons,
  type FillPolygons,
  type FillProjection,
  type FillTriangles
} from '../src/fill-triangles';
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
function square(x: number, y: number, size: number, clockwise = false): number[][] {
  const s = (value: number) => value / 1000;
  const ring = [
    [s(x), s(y)],
    [s(x + size), s(y)],
    [s(x + size), s(y + size)],
    [s(x), s(y + size)],
    [s(x), s(y)]
  ];
  return clockwise ? ring.reverse() : ring;
}

/** An outer ring the size of the tile, with `count` square holes of sides 1 to 7. */
function polygonWithHoles(count: number): number[][][] {
  const holes: number[][][] = [];
  for (let i = 0; i < count; i++) {
    holes.push(square(10 + (i % 40) * 20, 10 + Math.floor(i / 40) * 20, 1 + (i % 7)));
  }
  return [square(0, 0, 1000), ...holes];
}

/** A concave ring that is not closed. */
const concave = [
  [0.1, 0.1],
  [0.9, 0.1],
  [0.9, 0.9],
  [0.5, 0.4],
  [0.1, 0.9]
];

/** The densified longitude/latitude polygons that a projected view draws for tile polygons. */
function toLngLat(polygons: number[][][][], tile: TileIndex): number[][][][] {
  const features = polygons.map(coordinates => ({
    type: 'Feature',
    geometry: {type: 'Polygon', coordinates},
    properties: {layerName: 'wood'}
  }));
  return getTileFillPolygons(getTileFeaturesInLngLat(features, tile), null);
}

/** UTM zone 32N with coordinates and heights in feet. */
const FOOT_VIEW: (typeof VIEWS)[number] = {
  ...VIEWS[0],
  title: 'a projection in feet',
  crs: UTM_32N.replace('+units=m', '+units=us-ft +vunits=us-ft')
};

const viewports = new Map<string, any>();

beforeAll(async () => {
  for (const {crs, center, zoom} of [...VIEWS, FOOT_VIEW]) {
    const resolved = await projectionEngine.getCRS(crs);
    viewports.set(
      crs,
      new CustomProjectionViewport({crs: resolved, center, zoom, width: 800, height: 600} as any)
    );
  }
});

/** A device that reports WebGL, on which a fill draws the worker's triangles. */
function createDevice() {
  const device = new NullDevice({_cachePipelines: false});
  Object.defineProperty(device, 'type', {value: 'webgl'});
  return device;
}

/** The target positions (x, y) and triangles that deck.gl makes for polygons in a viewport. */
function getMainThreadTriangles(polygons: number[][][][], viewport: any) {
  const device = createDevice();
  let result: {positions: number[]; indices: number[]; vertexStarts: number[]} | undefined;
  try {
    testLayer({
      Layer: SolidPolygonLayer as any,
      device,
      viewport,
      draw: false,
      onError: error => {
        throw error;
      },
      testCases: [
        {
          title: 'triangulates on the main thread',
          props: {
            data: polygons.map(polygon => ({polygon})),
            getPolygon: (row: any) => row.polygon,
            // As `renderProjectedSubLayers` draws a tile.
            coordinateSystem: 'lnglat',
            coordinateOrigin: [0, 0, 0],
            modelMatrix: new Matrix4()
          },
          onAfterUpdate: ({layer}: {layer: any}) => {
            const tesselator = layer.state.polygonTesselator;
            const positions = Array.from(tesselator.get('positions') as Float64Array)
              .slice(0, tesselator.instanceCount * 3)
              .filter((_, index) => index % 3 !== 2);
            result = {
              positions,
              indices: Array.from(tesselator.get('indices') as Uint32Array),
              vertexStarts: Array.from(tesselator.vertexStarts as number[])
            };
          }
        }
      ]
    });
  } finally {
    device.destroy();
  }
  return result!;
}

/** The input of the worker for polygons in a viewport. */
function getWorkerInput(polygons: number[][][][], viewport: any): FillPolygons {
  return {...flattenFillPolygons(polygons), projection: getFillProjection(viewport)!};
}

/** Runs the task as the worker runs it, on a copy of its input. */
async function runTask(input: FillPolygons): Promise<FillTriangles> {
  const result = await ProjectedFillTask.process(structuredClone(input));
  if ('error' in result) {
    throw new Error(result.error);
  }
  return result.triangles;
}

/** The worker's triangles, with indices into all of their positions. */
function flatten(triangles: FillTriangles, polygonCount: number) {
  const indices: number[] = [];
  for (let polygon = 0; polygon < polygonCount; polygon++) {
    for (let i = triangles.indexStarts[polygon]; i < triangles.indexStarts[polygon + 1]; i++) {
      indices.push(triangles.indices[i] + triangles.vertexStarts[polygon]);
    }
  }
  return {
    positions: Array.from(triangles.positions),
    indices,
    vertexStarts: Array.from(triangles.vertexStarts)
  };
}

describe('getFillProjection', () => {
  test('describes the projection of a projected viewport', () => {
    const viewport = viewports.get(UTM_32N);
    const projection = getFillProjection(viewport);
    expect(projection).toEqual({
      crs: viewport.crs.signature,
      unitsPerWorldUnit: Array.from(viewport.distanceScales.unitsPerWorldUnit)
    });
  });

  test('keeps a projection with engine-specific grids on the main thread', async () => {
    const engine = new FullProjectionEngine({
      datumGrids: {
        local: {
          subgridCount: 1,
          shift: (x, y, inverse) => [x + (inverse ? -1e-5 : 1e-5), y]
        }
      }
    });
    const definition = UTM_32N.replace('+datum=WGS84', '+ellps=WGS84 +nadgrids=local');
    const crs = await engine.getCRS(definition);
    await expect(projectionEngine.getCRS(definition)).rejects.toThrow(/datum grid/i);
    const viewport = new CustomProjectionViewport({
      crs,
      center: VIEWS[0].center,
      zoom: VIEWS[0].zoom,
      width: 800,
      height: 600
    } as any);
    expect(Array.isArray(JSON.parse(crs.signature))).toBe(true);
    expect(getFillProjection(viewport)).toBeNull();
  });

  test('has no projection for a view that cuts or refines polygons', () => {
    const viewport = viewports.get(UTM_32N);
    expect(getFillProjection(null)).toBeNull();
    const withProps = (props: object) => Object.assign(Object.create(viewport), props);
    expect(getFillProjection(withProps({}))).not.toBeNull();
    expect(getFillProjection(withProps({resolution: 64}))).toBeNull();
    expect(getFillProjection(withProps({targetToCommonMatrix: new Matrix4()}))).toBeNull();
    expect(getFillProjection(withProps({crs: {}}))).toBeNull();
  });
});

describe('the fill task in a projected view', () => {
  const cases: [string, number[][][][]][] = [
    ['a square', [[square(0, 0, 1000)]]],
    ['a clockwise square', [[square(100, 100, 600, true)]]],
    ['a ring that is not closed', [[concave]]],
    ['a polygon with holes', [polygonWithHoles(30)]],
    ['a hole of the wrong winding', [[square(0, 0, 1000), square(100, 100, 300, true)]]],
    [
      'the polygons of a multipolygon',
      [[square(0, 0, 400)], [square(500, 500, 400), square(600, 600, 100)], [concave]]
    ]
  ];
  for (const view of VIEWS) {
    for (const [title, tilePolygons] of cases) {
      test(`makes the main-thread triangles of ${title} in ${view.title}`, async () => {
        const viewport = viewports.get(view.crs);
        const polygons = toLngLat(tilePolygons, view.tile);
        const main = getMainThreadTriangles(polygons, viewport);
        expect(main.indices.length).toBeGreaterThan(0);
        const triangles = await runTask(getWorkerInput(polygons, viewport));
        expect(triangles.projection).toBe(viewport.crs.signature);
        expect(flatten(triangles, polygons.length)).toEqual(main);
      });
    }

    test(`triangulates the outer ring and the largest holes only in ${view.title}`, async () => {
      const viewport = viewports.get(view.crs);
      const [rings] = toLngLat([polygonWithHoles(600)], view.tile);
      const input = getWorkerInput([rings], viewport);
      expect(input.polygonStarts[1]).toBe(MAX_FILL_RINGS);
      const triangles = await runTask(input);
      const main = getMainThreadTriangles([getFillRings(rings)], viewport);
      expect(flatten(triangles, 1)).toEqual(main);
    });
  }

  test('reports a projection that the worker cannot resolve', async () => {
    const polygons = toLngLat([[square(0, 0, 1000)]], VIEWS[0].tile);
    const input = getWorkerInput(polygons, viewports.get(UTM_32N));
    input.projection = {...input.projection!, crs: 'EPSG:999999'};
    expect(await ProjectedFillTask.process(input)).toHaveProperty('error');
  });

  test('is not triangulated by the map fill task, which has no projections', async () => {
    const polygons = toLngLat([[square(0, 0, 1000)]], VIEWS[0].tile);
    const input = getWorkerInput(polygons, viewports.get(UTM_32N));
    expect(await FillTask.process(input)).toHaveProperty('error');
  });
});

describe('getFillPolygonData of projected triangles', () => {
  test('returns the triangles of the projection that the rows are drawn in only', async () => {
    const viewport = viewports.get(UTM_32N);
    const polygons = toLngLat([[square(0, 0, 500)], [concave]], VIEWS[0].tile);
    setFillTriangles(polygons, await runTask(getWorkerInput(polygons, viewport)));
    const rows = polygons.map((coordinates, index) => ({
      geometry: {type: 'Polygon', coordinates},
      __source: {index, object: {id: index}}
    }));
    expect(getFillPolygonData(rows)).toBeNull();
    expect(getFillPolygonData(rows, 'EPSG:3857')).toBeNull();
    const data = getFillPolygonData(rows, viewport.crs.signature)!;
    expect(data).not.toBeNull();
    expect(Array.from(data.attributes.getPolygon.value)).toEqual(
      getMainThreadTriangles(polygons, viewport).positions
    );
  });
});

const SOURCES = {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}};
/** A sprite with the image `bricks`. */
const SPRITE = {
  id: 'default',
  image: {width: 16, height: 16, data: new Uint8Array(16 * 16 * 4)} as any,
  mapping: {bricks: {x: 0, y: 0, width: 16, height: 16, mask: false, pixelRatio: 1}}
};

/**
 * Initializes a style layer's tile sublayer for tile-local `features` in a projected view, as
 * `renderProjectedSubLayers` draws it; returns its fill.
 */
function initializeProjectedFill(
  features: unknown[],
  styleLayer: Record<string, unknown>,
  view: (typeof VIEWS)[number],
  nextView?: (typeof VIEWS)[number]
): any {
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
    spriteAtlases: [SPRITE],
    styleDefinition: {
      version: 8,
      sources: SOURCES,
      layers: [{...styleLayer, source: 'tiles', 'source-layer': 'wood'}]
    } as any
  }).find(layer => layer.id === 'test-tiles');
  const [layer] = [
    vectorLayer.props.renderSubLayers({
      id: 'test-tiles-tile',
      data: getTileFeaturesInLngLat(features as any[], view.tile),
      tile: {index: view.tile}
    })
  ].flat(3);
  const device = createDevice();
  const fills: any[] = [];
  /** Records the fill sublayer after an update. */
  const onAfterUpdate = ({subLayers}: {subLayers: any[]}) => {
    const fill = subLayers.find(sublayer => sublayer.id.endsWith('polygons-fill'));
    if (fill) {
      const tesselator = fill.state.polygonTesselator;
      const attributes = fill.getAttributeManager().attributes;
      const positions = attributes.vertexPositions?.value ?? tesselator.get('positions');
      const size = fill.props.data.attributes?.getPolygon ? 2 : 3;
      fills.push({
        props: fill.props,
        positions: Array.from(positions as Float64Array)
          .slice(0, tesselator.instanceCount * size)
          .filter((_, index) => size === 2 || index % 3 !== 2),
        indices: Array.from(attributes.indices.value),
        vertexCount: tesselator.vertexCount,
        // What the walls of an extrusion are drawn from.
        walls: {
          positions: Array.from(positions as Float64Array).slice(0, tesselator.instanceCount * size),
          vertexValid: Array.from(tesselator.get('vertexValid')).slice(0, tesselator.instanceCount),
          vertexStarts: Array.from(tesselator.vertexStarts),
          elevations: Array.from(attributes.elevations.value ?? []).slice(0, tesselator.instanceCount)
        },
        wallDistances: attributes.fillExtrusionPatternDistances?.value
      });
    }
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
          title: 'initializes the fill',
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
                // As deck.gl draws the layer in the new view: the projection has changed.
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
  return nextView ? fills : fills[0];
}

describe('a fill sublayer in a projected view', () => {
  const FILL = {id: 'wood', type: 'fill', paint: {'fill-color': '#0f0'}};
  /** Tile-local features of the source layer `wood`. */
  function getFeatures() {
    return [
      {type: 'Polygon', coordinates: polygonWithHoles(20)},
      {type: 'MultiPolygon', coordinates: [[square(0, 0, 300)], [[...concave, concave[0]]]]},
      {type: 'Polygon', coordinates: [square(500, 500, 400, true)]}
    ].map((geometry, id) => ({type: 'Feature', id, geometry, properties: {layerName: 'wood'}}));
  }
  /** Triangulates the fills of the features in the worker task, for a view. */
  async function triangulate(features: any[], view: (typeof VIEWS)[number]) {
    const polygons = getTileFillPolygons(getTileFeaturesInLngLat(features, view.tile), null);
    setFillTriangles(polygons, await runTask(getWorkerInput(polygons, viewports.get(view.crs))));
  }

  for (const view of VIEWS) {
    test(`draws the worker triangles in ${view.title}, as the main thread does`, async () => {
      const features = getFeatures();
      await triangulate(features, view);
      const fill = initializeProjectedFill(features, FILL, view);
      const mainThread = initializeProjectedFill(getFeatures(), FILL, view);
      expect(fill.props._normalize).toBe(false);
      expect(fill.props.coordinateSystem).toBe(viewports.get(view.crs).crs.signature);
      expect(mainThread.props._normalize).toBe(true);
      expect(mainThread.props.data.attributes).toBeUndefined();
      expect(fill.indices).toEqual(mainThread.indices);
      expect(fill.vertexCount).toBe(mainThread.vertexCount);
      expect(fill.positions).toEqual(mainThread.positions);
    });
  }

  test('triangulates on the main thread with the triangles of another projection', async () => {
    const features = getFeatures();
    await triangulate(features, {...VIEWS[1], tile: VIEWS[0].tile});
    const fill = initializeProjectedFill(features, FILL, VIEWS[0]);
    expect(fill.props.data.attributes).toBeUndefined();
    expect(fill.props.coordinateSystem).toBe('lnglat');
  });

  test('draws the rows on the main thread when the view changes its projection', async () => {
    const features = getFeatures();
    await triangulate(features, VIEWS[0]);
    const [fill, next] = initializeProjectedFill(features, FILL, VIEWS[0], VIEWS[1]);
    expect(fill.props.data.attributes).toBeDefined();
    expect(next.props.data.attributes).toBeUndefined();
    expect(next.props.data).toHaveLength(fill.props.data.length);
    expect(next.props._normalize).toBe(true);
    expect(next.props.coordinateSystem).toBe('lnglat');
    expect(next.indices.length).toBeGreaterThan(0);
  });

  const EXTRUSION = {
    id: 'wood',
    type: 'fill-extrusion',
    paint: {'fill-extrusion-color': '#0f0', 'fill-extrusion-height': ['+', 10, ['id']]}
  };
  /** The base of the features 1 and 2; the feature 0, which has holes, stands on the ground. */
  const RAISED = {
    ...EXTRUSION,
    paint: {...EXTRUSION.paint, 'fill-extrusion-base': ['*', 3, ['id']]}
  };
  const RAISED_WITH_HOLES = {
    ...EXTRUSION,
    paint: {...EXTRUSION.paint, 'fill-extrusion-base': 5}
  };

  for (const view of [...VIEWS, FOOT_VIEW]) {
    test.each([
      ['on the ground', EXTRUSION],
      ['at the base of each feature', RAISED],
      ['with holes above the ground', RAISED_WITH_HOLES]
    ])(`extrudes the worker triangles %s in ${view.title}, as the main thread does`, async (_title, styleLayer) => {
      const features = getFeatures();
      await triangulate(features, view);
      const extrusion = initializeProjectedFill(features, styleLayer, view);
      const mainThread = initializeProjectedFill(getFeatures(), styleLayer, view);
      expect(extrusion.props.data.attributes.indices).toBeInstanceOf(Uint32Array);
      expect(mainThread.props.data.attributes).toBeUndefined();
      expect(extrusion.indices).toEqual(mainThread.indices);
      expect(extrusion.vertexCount).toBe(mainThread.vertexCount);
      // The end of each hole has no wall to the next ring.
      expect(mainThread.walls.vertexValid.filter((valid: number) => valid === 0)).toHaveLength(24);
      expect(extrusion.walls).toEqual(mainThread.walls);
    });
  }

  for (const view of [...VIEWS, FOOT_VIEW]) {
    test.each(['the worker', 'the main thread'])(
      `continues the image of a wall at the vertices added to it, from %s in ${view.title}`,
      async source => {
        // Each side of the square is a wall in 8 parts.
        const geometry = {type: 'Polygon', coordinates: [square(200, 300, 500)]};
        const features = [{type: 'Feature', id: 0, geometry, properties: {layerName: 'wood'}}];
        if (source === 'the worker') {
          await triangulate(features, view);
        }
        const paint = {...EXTRUSION.paint, 'fill-extrusion-pattern': 'bricks'};
        const {props, walls, wallDistances} = initializeProjectedFill(features, {...EXTRUSION, paint}, view);
        expect(Boolean(props.data.attributes)).toBe(source === 'the worker');
        expect(walls.vertexStarts).toEqual([0, 33]);
        // The ring goes to the left, and each wall is measured from its left end.
        const [rightEnds, leftEnds] = [0, 1].map(end =>
          Array.from({length: 32}, (_, index) => wallDistances[index * 2 + end] as number)
        );
        const expected = leftEnds.map((_, index) =>
          index % 8 < 7 ? rightEnds[index + 1] : (rightEnds[index - 15] ?? 0)
        );
        const [length] = rightEnds;
        expect(length).toBeGreaterThan(0);
        leftEnds.forEach((distance, index) => {
          expect(distance / length, `part ${index}`).toBeCloseTo(expected[index] / length, 5);
        });
      }
    );
  }

  test('extrudes the rows on the main thread when the view changes its projection', async () => {
    const features = getFeatures();
    await triangulate(features, VIEWS[0]);
    const [extrusion, next] = initializeProjectedFill(features, RAISED, VIEWS[0], VIEWS[1]);
    const [, mainThread] = initializeProjectedFill(getFeatures(), RAISED, VIEWS[0], VIEWS[1]);
    expect(extrusion.props.data.attributes).toBeDefined();
    expect(next.props.data.attributes).toBeUndefined();
    expect(next.props.coordinateSystem).toBe('lnglat');
    expect(next.indices).toEqual(mainThread.indices);
    expect(next.walls).toEqual(mainThread.walls);
  });
});

describe('a polygon of the whole world', () => {
  /** The area of the triangles, and of the rings: the outer ring less its holes. */
  const getAreas = (polygons: number[][][][], converter: any, crs: string) => {
    const {positions, indices} = triangulateFillPolygons(
      {...flattenFillPolygons(polygons), projection: {crs, unitsPerWorldUnit: [1, 1, 1]}},
      converter
    );
    const ringArea = (ring: number[][]) => {
      const points = ring.map(position => converter.from(position));
      return Math.abs(
        points.reduce((sum, [x, y], i) => {
          const [x1, y1] = points[(i + 1) % points.length];
          return sum + x * y1 - x1 * y;
        }, 0) / 2
      );
    };
    let triangles = 0;
    for (let i = 0; i < indices.length; i += 3) {
      triangles += ringArea(
        [0, 1, 2].map(k => converter.to([positions[2 * indices[i + k]], positions[2 * indices[i + k] + 1]]))
      );
    }
    const [outer, ...holes] = polygons[0].map(ringArea);
    return {triangles, rings: holes.reduce((area, hole) => area - hole, outer)};
  };

  test.each([
    ['Web Mercator', 'EPSG:3857'],
    ['Equal Earth', '+proj=eqearth +lon_0=0 +datum=WGS84 +units=m'],
    ['Robinson', '+proj=robin +lon_0=0 +datum=WGS84 +units=m']
  ])('keeps its holes in %s', async (_title, crs) => {
    const resolved = await projectionEngine.getCRS(crs);
    // The ocean of tile 0/0/0: its outer ring is in the buffer of the tile, on both sides of the
    // world. One of the holes is at the antimeridian.
    const ocean = [
      [[-0.016, 0.01], [1.016, 0.01], [1.016, 0.99], [-0.016, 0.99], [-0.016, 0.01]],
      square(200, 200, 200, true),
      square(500, 300, 300, true),
      square(970, 200, 60, true)
    ];
    const polygons = toLngLat([ocean], {x: 0, y: 0, z: 0});
    const {triangles, rings} = getAreas(polygons, resolved.converter.WGS84, resolved.signature);
    expect(triangles / rings).toBeCloseTo(1, 2);
  });

  test.each([
    ['in the buffer of the tile', 0.016],
    ['at the antimeridian', 0]
  ])('keeps holes that end at the antimeridian, with the outer ring %s', async (_title, buffer) => {
    const resolved = await projectionEngine.getCRS('+proj=eqearth +lon_0=0 +datum=WGS84 +units=m');
    const [west, east] = [-buffer, 1 + buffer];
    const outer = [[west, 0.01], [east, 0.01], [east, 0.99], [west, 0.99], [west, 0.01]];
    // Each hole has a side on the 180 degree meridian, which the projection curves.
    const holes = [square(0, 200, 230, true), square(770, 130, 230, true), square(900, 610, 100, true)];
    const getArea = (rings: number[][][]) =>
      getAreas(toLngLat([rings], {x: 0, y: 0, z: 0}), resolved.converter.WGS84, resolved.signature).triangles;
    const land = holes.reduce((area, hole) => area + getArea([hole]), 0);
    expect(getArea([outer, ...holes]) / (getArea([outer]) - land)).toBeCloseTo(1, 3);
  });
});
