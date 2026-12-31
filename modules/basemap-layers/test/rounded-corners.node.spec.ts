// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * `fill-extrusion-rounded-corner-distance`: the shape of the corners and the light on their walls,
 * against the values of MapLibre GL JS (`round_polygon_corners.test.ts`), in its tile units.
 */

import {
  _CustomProjectionViewport as CustomProjectionViewport,
  _GlobeViewport as GlobeViewport,
  type Layer,
  LayerManager,
  type Viewport,
  WebMercatorViewport
} from '@deck.gl/core';
import {SolidPolygonLayer} from '@deck.gl/layers';
import {NullDevice} from '@luma.gl/core/test-utils';
import {Matrix4} from '@math.gl/core/matrix';
import {projectionEngine} from '@math.gl/geospatial/projection';
import {afterEach, beforeAll, describe, expect, test} from 'vitest';
import {getBasemapLayers} from '../src/index';
import {type GeographicTileView, getTileFeaturesInLngLat} from '../src/projected-tile-data';
import {getTileWallPlane, getWallTurns, roundPolygonCorners} from '../src/rounded-corners';

const TILE_SIZE = 8192;
const TILE = {x: 500, y: 300, z: 10};

type Ring = number[][];

/** A ring of tile units in the positions of a map: from 0 to 1 across the tile. */
const toLocal = (ring: Ring): Ring =>
  ring.map(([x, y, ...rest]) => [x / TILE_SIZE, y / TILE_SIZE, ...rest]);
/** The same ring in longitudes and latitudes. A view adds vertices to its long edges. */
const toLngLat = (ring: Ring, view: GeographicTileView = null, tile = TILE): Ring => {
  const {geometry} = getTileFeaturesInLngLat(
    [{type: 'Feature', properties: {}, geometry: {type: 'Polygon', coordinates: [toLocal(ring)]}}],
    tile,
    view
  )[0];
  // A polygon that ends at the antimeridian can have more than one part.
  return geometry.type === 'Polygon' ? geometry.coordinates[0] : geometry.coordinates[0][0];
};

const SQUARE: Ring = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];

describe('roundPolygonCorners', () => {
  const round = (ring: Ring, distance: number, tile = TILE): Ring =>
    roundPolygonCorners([toLocal(ring)], {distance, tile, isLngLat: false})[0].map(
      ([x, y]) => [x * TILE_SIZE, y * TILE_SIZE]
    );

  test('replaces a corner by an arc on the tile grid', () => {
    expect(round(SQUARE, 2)).toEqual([
      [0, 1], [0, 0], [1, 0], [9, 0], [10, 0], [10, 1],
      [10, 9], [10, 10], [9, 10], [1, 10], [0, 10], [0, 9], [0, 1]
    ]);
  });

  test('takes at most a fifth of an edge at each of its corners', () => {
    expect(round(SQUARE, 1000)).toEqual([
      [0, 2], [0, 1], [1, 0], [2, 0], [8, 0], [9, 0], [10, 1], [10, 2],
      [10, 8], [10, 9], [9, 10], [8, 10], [2, 10], [1, 10], [0, 9], [0, 8], [0, 2]
    ]);
  });

  test('keeps the corners of an edge that the tile was cut at', () => {
    const ring = [[1000, -100], [3000, -100], [3000, 4000], [1000, 4000], [1000, -100]];
    expect(round(ring, 1000)).toEqual([
      [1000, -100], [3000, -100],
      [3000, 3600], [2946, 3800], [2800, 3946], [2600, 4000],
      [1400, 4000], [1200, 3946], [1054, 3800], [1000, 3600],
      [1000, -100]
    ]);
  });

  test.each(['globe', 'projected'] as const)(
    'keeps the corners in the buffer of a tile at a pole, in a view of type %s',
    view => {
      for (const [y, outside, inside] of [[0, -256, 512], [63, 8448, 7680]]) {
        const tile = {x: 32, y, z: 6};
        const ring = [[3600, outside], [4400, outside], [4400, inside], [3600, inside], [3600, outside]];
        const rounded = roundPolygonCorners([toLngLat(ring, view, tile)], {
          distance: 600,
          tile,
          isLngLat: true
        })[0];
        // The corners in the buffer stay, and the corners in the tile do not.
        const has = (vertex: number[]) => {
          const [place] = toLngLat([vertex, vertex, vertex], null, tile);
          return rounded.some(([x, y]) => Math.hypot(x - place[0], y - place[1]) < 1e-9);
        };
        expect(ring.slice(0, 4).map(has)).toEqual([true, true, false, false]);
      }
    }
  );

  test('puts the corners on the tile grid before it looks for edges of the tile', () => {
    // The left side is half a unit outside the tile, as in a tile with a finer grid. MapLibre GL JS
    // rounds it to the edge of the tile, where no cut is.
    const ring = [[-0.5, 1000], [499.5, 1000], [499.5, 1500], [-0.5, 1500], [-0.5, 1000]];
    const onGrid = ring.map(position => position.map(Math.round));
    const rounded = round(ring, 50);
    expect(rounded).toHaveLength(4 * 4 + 1);
    expect(rounded).toEqual(round(onGrid, 50));
  });

  test('keeps a vertex on a straight edge, and a spike', () => {
    const ring = [[0, 0], [5, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    expect(round(ring, 5)).toEqual([
      [0, 1], [0, 0], [1, 0], [5, 0], [9, 0], [10, 0], [10, 1],
      [10, 8], [10, 9], [9, 10], [8, 10], [2, 10], [1, 10], [0, 9], [0, 8], [0, 1]
    ]);
    const spike = [[0, 0], [100, 0], [0, 0.4], [0, 0]];
    expect(round(spike, 5)).toEqual(spike);
  });

  test('keeps a corner that is smaller than the tile grid, and a ring without an area', () => {
    expect(round(SQUARE, 0.1)).toEqual(SQUARE);
    const line = [[0, 0], [50, 50], [0, 0]];
    expect(round(line, 10)).toEqual(line);
    const rings = [toLocal(SQUARE)];
    expect(roundPolygonCorners(rings, {distance: 0, tile: TILE, isLngLat: false})).toBe(rings);
  });

  /** The rounded ring in longitudes and latitudes, as a globe or a projected view draws it. */
  const roundLngLat = (
    source: Ring,
    distance: number,
    view: GeographicTileView,
    tile = TILE
  ): Ring => {
    const isProjected = view === 'projected';
    return roundPolygonCorners([source], {distance, tile, isLngLat: true, isProjected})[0];
  };

  const expectSamePlaces = (actual: Ring, expected: Ring) => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((position, i) => {
      expect(position).toHaveLength(expected[i].length);
      position.forEach((value, axis) => expect(value).toBeCloseTo(expected[i][axis], 9));
    });
  };

  /**
   * The views that add vertices to the long edges of the polygons of a tile: a projected view, and a
   * globe in the tiles of the low levels. `scale` is how much wider the tile is than `TILE`.
   */
  const DIVIDED_VIEWS = [
    {name: 'a projected view', view: 'projected', tile: TILE, scale: 1},
    {name: 'a globe at a low zoom', view: 'globe', tile: {x: 31, y: 18, z: 6}, scale: 2 ** 4}
  ] as const;

  test.each([
    // The arcs go past the vertices that these views add.
    ...DIVIDED_VIEWS.map(view => ({...view, isDivided: true})),
    {
      name: 'a globe',
      view: 'globe',
      tile: {x: 8000, y: 4800, z: 14},
      scale: 2 ** -4,
      isDivided: false
    } as const
  ])('rounds longitudes and latitudes at the same places in $name', viewCase => {
    const {view, tile, scale, isDivided} = viewCase;
    const ring = [[-300, 200, 7], [900, 700, 7], [500, 5100, 7], [-200, 4500, 7], [-300, 200, 7]];
    const source = toLngLat(ring, view, tile);
    expect(source.length > ring.length).toBe(isDivided);
    const rounded = roundLngLat(source, 800 * scale, view, tile);
    const expected = round(ring, 800 * scale, tile).map(position => [...position, 7]);
    expect(rounded.length).toBeGreaterThan(source.length);
    expectSamePlaces(rounded, toLngLat(expected, view, tile));
  });

  test.each(DIVIDED_VIEWS)(
    'keeps the vertices of the tile on a straight edge in $name',
    ({view, tile, scale}) => {
      // An arc takes a fifth of the edge from [0, 0] to [10, 0], and not of the whole wall.
      const ring = [[0, 0], [10, 0], [4000, 0], [4000, 4000], [0, 4000], [0, 0]];
      const rounded = roundLngLat(toLngLat(ring, view, tile), 1000 * scale, view, tile);
      const expected = round(ring, 1000 * scale, tile);
      expect(expected).toContainEqual([2, 0]);
      expectSamePlaces(rounded, toLngLat(expected, view, tile));
    }
  );

  test.each([
    // A building goes past the antimeridian. Its tile is the last one, or the first one.
    {name: 'the last tile', x: 2 ** 14 - 1, ring: [[7892, 1000], [8292, 1000], [8292, 1300], [7892, 1300], [7892, 1000]]},
    {name: 'the first tile', x: 0, ring: [[-100, 1000], [300, 1000], [300, 1300], [-100, 1300], [-100, 1000]]}
  ])('keeps the corners where a projected view ends a building in $name', ({x, ring}) => {
    const tile = {x, y: 8192, z: 14};
    const getLngLat = (source: Ring) => toLngLat(source, 'projected', tile);
    const source = getLngLat(ring);
    const longitudes = source.map(([longitude]) => Math.abs(longitude));
    const edge = Math.max(...longitudes);
    expect(edge).toBeLessThan(180);
    const rounded = roundLngLat(source, 20, 'projected', tile);
    // Two corners have an arc of four vertices. The other two stay, at the same places.
    expect(rounded).toHaveLength(2 * 4 + 2 + 1);
    // Without the first vertex, which is also the last one.
    const atEdge = (vertices: Ring) =>
      vertices.slice(1).filter(([longitude]) => Math.abs(longitude) === edge);
    expect(atEdge(rounded)).toHaveLength(2);
    expect(atEdge(source)).toEqual(expect.arrayContaining(atEdge(rounded)));
    // An arc next to the antimeridian does not touch it: a projection can move 180 degrees to
    // the other side of the world.
    const near = ring.map(([u, v]) => [x ? Math.min(u, 8191.6) : Math.max(u, 0.4), v]);
    for (const [longitude] of roundLngLat(getLngLat(near), 20, 'projected', tile)) {
      expect(Math.abs(longitude)).toBeLessThan(180);
    }
  });

  test('adds no more vertices to the polygons of a tile than their view', () => {
    const square = [[0, 0], [TILE_SIZE, 0], [TILE_SIZE, TILE_SIZE], [0, TILE_SIZE], [0, 0]];
    const source = toLngLat(square, 'projected');
    const budget = {vertices: 100};
    const rounding = {distance: 1, tile: TILE, isLngLat: true, isProjected: true};
    const counts = [1, 2, 3].map(() => roundPolygonCorners([source], rounding, budget)[0].length);
    // Each side has 16 parts. The second square gets the rest, and the third one nothing.
    expect(counts[0]).toBe(counts[2] + 60);
    expect(counts[1]).toBe(counts[2] + 30);
    expect(budget.vertices).toBe(10);
  });
});

describe('getWallTurns', () => {
  /**
   * The normals at the start and at the end of each wall of a ring in tile units (y to the south),
   * as MapLibre gives them: across the wall, to the left of a viewer who looks along it.
   */
  const getNormals = (ring: Ring, isLngLat = false): (number[] | null)[] => {
    const positions = (isLngLat ? toLngLat(ring) : toLocal(ring)).flatMap(([x, y]) => [x, y, 0]);
    const valid = ring.map((_, i) => (i < ring.length - 1 ? 1 : 0));
    const plane = getTileWallPlane({distance: 1, tile: TILE, isLngLat});
    const turns = getWallTurns(new Float64Array(positions), valid, plane);
    return ring.slice(1).map(([x, y], i) => {
      const [dx, dy] = [x - ring[i][0], y - ring[i][1]];
      return [turns[i * 2], turns[i * 2 + 1]].flatMap(turn => {
        // The turns are counterclockwise with y to the north.
        const angle = Math.atan2(dx, -dy) - turn;
        return [Math.cos(angle), Math.sin(angle)].map(value => Math.round(value * 100) / 100 + 0);
      });
    });
  };

  test.each([false, true])('has one normal at a shallow turn (longitudes: %s)', isLngLat => {
    expect(getNormals([[0, 0], [10, 0], [20, 5]], isLngLat)).toEqual([
      [0, 1, -0.24, 0.97],
      [-0.24, 0.97, -0.45, 0.89]
    ]);
    // The last wall of a closed ring meets the first.
    expect(getNormals([[0, 0], [10, 0], [20, 5], [-10, 5], [0, 0]], isLngLat)).toEqual([
      [0.24, 0.97, -0.24, 0.97],
      [-0.24, 0.97, -0.45, 0.89],
      [0, -1, 0, -1],
      [0.45, 0.89, 0.24, 0.97]
    ]);
  });

  test('keeps the normal of a wall that is much longer than the next', () => {
    expect(getNormals([[0, 0], [100, 0], [102, 1]])).toEqual([
      [0, 1, 0, 1],
      [0, 1, -0.45, 0.89]
    ]);
  });

  test('keeps the normals of the walls at a sharp turn', () => {
    expect(getNormals([[0, 0], [10, 0], [20, 10]])).toEqual([
      [0, 1, 0, 1],
      [-0.71, 0.71, -0.71, 0.71]
    ]);
  });

  test('does not turn a normal to an edge that the tile was cut at', () => {
    const ring = [[-10, 0], [-10, 10], [-8, 20]];
    // The first edge is outside the tile, along its side.
    expect(getNormals(ring)[1]).toEqual([-0.98, 0.2, -0.98, 0.2]);
    const inside = ring.map(([x, y]) => [x + 100, y]);
    expect(getNormals(inside)[1]).not.toEqual([-0.98, 0.2, -0.98, 0.2]);
  });

  test('starts again after a vertex without a wall, and ignores old values', () => {
    const plane = getTileWallPlane({distance: 1, tile: TILE, isLngLat: false});
    const ring = toLocal([[0, 0], [10, 0], [20, 5]]).flatMap(([x, y]) => [x, y, 0]);
    const one = getWallTurns(ring, [1, 1, 0], plane);
    const two = getWallTurns([...ring, ...ring, 9, 9, 9], [1, 1, 0, 1, 1, 0, 1], plane, 6);
    expect([...two]).toEqual([...one, ...one]);
    expect(one[1]).not.toBe(0);
  });
});

describe('a fill-extrusion layer with a rounded corner distance', () => {
  let manager: LayerManager | null = null;

  afterEach(() => {
    manager?.setLayers([]);
    manager?.finalize();
    manager = null;
  });

  const BUILDING = {
    type: 'Feature',
    properties: {layerName: 'building'},
    geometry: {type: 'Polygon', coordinates: [toLocal([[0, 0], [4096, 0], [4096, 4096], [0, 4096], [0, 0]])]}
  };
  const ZOOM = 14;
  const VIEWS: Record<string, Viewport> = {
    map: new WebMercatorViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom: ZOOM}),
    globe: new GlobeViewport({width: 100, height: 100, longitude: 0, latitude: 0, zoom: 11})
  };

  beforeAll(async () => {
    const crs = await projectionEngine.getCRS('+proj=utm +zone=31 +datum=WGS84 +units=m +no_defs');
    const size = {width: 100, height: 100};
    VIEWS.projected = new CustomProjectionViewport({crs, center: [0, 0, 0], zoom: ZOOM, ...size});
  });

  type RenderOptions = {
    paint?: Record<string, unknown>;
    /** The level of the tile. */
    zoom?: number;
    extrusionLighting?: 'deck';
  };

  /** The sublayers of the style layer for one tile. */
  function renderBuildings(
    layout: Record<string, unknown>,
    mode: 'map' | 'globe' | 'projected' = 'map',
    {paint, zoom = ZOOM, ...options}: RenderOptions = {}
  ): Layer[] {
    const isProjected = mode === 'projected';
    const layers = getBasemapLayers({
      idPrefix: 'test',
      mode: isProjected ? 'map' : mode,
      projected: isProjected,
      zoom,
      styleDefinition: {
        version: 8,
        sources: {tiles: {type: 'vector', tiles: ['https://tiles.example.com/{z}/{x}/{y}.mvt']}},
        layers: [
          {
            id: 'building',
            type: 'fill-extrusion',
            source: 'tiles',
            'source-layer': 'building',
            layout,
            paint: {'fill-extrusion-height': 10, 'fill-extrusion-base': 2, ...paint}
          }
        ]
      },
      ...options
    } as any);
    const vectorLayer: any = layers.find(layer => layer.id === 'test-tiles');
    const index = {x: 2 ** (zoom - 1), y: 2 ** (zoom - 1), z: zoom};
    const scale = 512 / 2 ** zoom;
    return vectorLayer.props
      .renderSubLayers({
        ...vectorLayer.props,
        id: 'test-tiles-tile',
        tile: {index},
        // As the tile layer draws the tile.
        ...(mode === 'map'
          ? {
              data: [BUILDING],
              coordinateSystem: 'cartesian',
              coordinateOrigin: [256, 256, 0],
              modelMatrix: new Matrix4().scale([scale, -scale, 1])
            }
          : {
              data: getTileFeaturesInLngLat([BUILDING], index, isProjected ? 'projected' : 'globe'),
              coordinateSystem: 'lnglat',
              coordinateOrigin: [0, 0, 0],
              modelMatrix: new Matrix4()
            })
      })
      .flat()
      .filter(Boolean);
  }

  /** The layer that draws the polygons of `sublayers`. */
  function draw(sublayers: Layer[], viewport: Viewport): any {
    manager ??= new LayerManager(new NullDevice({}), {viewport});
    manager.setProps({
      onError: (error: Error) => {
        throw error;
      }
    });
    manager.setLayers(sublayers);
    manager.updateLayers();
    return manager.getLayers().find(layer => layer instanceof SolidPolygonLayer);
  }

  const getVertexCount = (layer: any) => layer.state.polygonTesselator.instanceCount;
  const getTurns = (layer: any): number[] => {
    const {attributes} = layer.getAttributeManager();
    return attributes.fillExtrusionWallEnds ? [...attributes.fillExtrusionWallEnds.value] : [];
  };

  test.each(['map', 'globe'] as const)('draws the arcs, with a smooth light, on a %s', mode => {
    const sharp = draw(renderBuildings({}, mode), VIEWS[mode]);
    expect(getVertexCount(sharp)).toBe(5);
    expect(getTurns(sharp)).toEqual([]);

    const layout = {'fill-extrusion-rounded-corner-distance': 50};
    const rounded = draw(renderBuildings(layout, mode), VIEWS[mode]);
    // Three segments of 30 degrees at each corner, and the first vertex again.
    expect(getVertexCount(rounded)).toBe(17);
    // The long walls keep their normals. A segment of an arc turns 15 degrees to a long wall, and
    // to the middle of the 30 degrees between it and the next segment.
    const turns = getTurns(rounded).map(turn => Math.round((Math.abs(turn) * 180) / Math.PI));
    expect(new Set(turns)).toEqual(new Set([0, 15]));
    expect(turns.filter(turn => turn === 15)).toHaveLength(4 * 3 * 2);

    // A pick gives the feature of the tile.
    const {object} = rounded.getPickingInfo({info: {index: 0}, mode: 'hover'} as any);
    expect(object.geometry.coordinates[0]).toHaveLength(5);
  });

  test.each([
    {mode: 'projected', zoom: ZOOM},
    {mode: 'globe', zoom: 6}
  ] as const)(
    'draws the same arcs for a building above the ground in $mode mode',
    ({mode, zoom}) => {
      // The sides of the building have added vertices, which the arcs go past.
      const side = 40_075_017 / 2 ** (zoom + 1);
      const layout = {'fill-extrusion-rounded-corner-distance': 0.15 * side};
      const getPositions = (base: number): number[][] => {
        const options = {paint: {'fill-extrusion-base': base}, zoom};
        const layer = draw(renderBuildings(layout, mode, options), VIEWS[mode]);
        const positions = layer.state.polygonTesselator.get('positions');
        return Array.from({length: getVertexCount(layer)}, (_, i) => [
          ...positions.subarray(i * 3, i * 3 + 3)
        ]);
      };
      const ground = getPositions(0);
      const raised = getPositions(2);
      expect(ground.length).toBeGreaterThan(17);
      expect(raised.map(([x, y]) => [x, y])).toEqual(ground.map(([x, y]) => [x, y]));
      expect(ground.every(([, , z]) => z === 0)).toBe(true);
      expect(raised.every(([, , z]) => z > 0)).toBe(true);
    }
  );

  test('draws new arcs for another distance', () => {
    const getPositions = (distance: number): number[] => {
      const layout = {'fill-extrusion-rounded-corner-distance': distance};
      const layer = draw(renderBuildings(layout), VIEWS.map);
      return [...layer.state.polygonTesselator.get('positions')].slice(0, 51);
    };
    const first = getPositions(5);
    const second = getPositions(20);
    expect(second).toHaveLength(first.length);
    expect(second).not.toEqual(first);
    expect(getPositions(5)).toEqual(first);
  });

  test('keeps the corners without a positive number', () => {
    for (const distance of [0, -3, '5', ['literal', 5], null]) {
      const layout = {'fill-extrusion-rounded-corner-distance': distance};
      expect(getVertexCount(draw(renderBuildings(layout), VIEWS.map))).toBe(5);
    }
  });

  test("draws the arcs with deck.gl's lights too", () => {
    const layout = {'fill-extrusion-rounded-corner-distance': 5};
    const sublayers = renderBuildings(layout, 'map', {extrusionLighting: 'deck'});
    const layer = draw(sublayers, VIEWS.map);
    expect(getVertexCount(layer)).toBe(17);
    expect(getTurns(layer)).toEqual([]);
    // The light of the style needs the turns, which deck.gl adds only to a new layer.
    const smooth = draw(renderBuildings(layout), VIEWS.map);
    expect(getTurns(smooth)).toHaveLength(2 * 17);
  });
});
