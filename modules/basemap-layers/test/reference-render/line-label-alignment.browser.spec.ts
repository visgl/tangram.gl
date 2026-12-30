// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Text along lines that faces the viewer (`text-pitch-alignment: viewport`), text with upright glyphs
 * (`text-rotation-alignment: viewport-glyph`) and glyphs turned by `text-rotate`, measured against
 * MapLibre GL JS on a map and on a globe. Each case draws one label with both renderers, and compares
 * its place, its shape and how much of the picture it covers. With
 * `VITE_LINE_LABEL_ALIGNMENT_OUTPUT=1`, the renders and the measured values of each case are written to
 * `__output__/`.
 */

import {describe, expect, test} from 'vitest';
import {loadReferenceStyle} from './fixtures';
import {createGlobeRenderer} from './globe-renderer';
import {compareLabelShapes} from './label-shape';
import {renderBasemapLayer, renderMapLibre} from './renderers';
import type {ReferenceScene} from './scenes';

const env = (import.meta as any).env || {};
const OUTPUT = env.VITE_LINE_LABEL_ALIGNMENT_OUTPUT === '1';

type LineLabelCase = {
  id: string;
  /** On a map, in pixels from the middle of the view, x east and y north. On a globe, in degrees. */
  line?: number[][];
  camera?: {pitch?: number; bearing?: number};
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};
type GlobeLabelCase = LineLabelCase & {
  center: [number, number];
  zoom?: number;
  /** Whether MapLibre GL JS does not draw the label. */
  isHidden?: boolean;
};

const FACING = {'text-pitch-alignment': 'viewport'};
const UPRIGHT_GLYPHS = {'text-rotation-alignment': 'viewport-glyph'};

const MAP_ZOOM = 12;
/** The tiles of the map have this zoom, and the view looks at the middle of one: one label per line. */
const TILE_ZOOM = 10;
const TILES = 2 ** TILE_ZOOM;
const PIXELS = 512 * 2 ** MAP_ZOOM;

/** The longitude and latitude of a place, in pixels from the middle of the view of the map. */
function getMapPosition([east, north]: number[]): [number, number] {
  const x = 540.5 / TILES + east / PIXELS;
  const y = 387.5 / TILES - north / PIXELS;
  return [360 * x - 180, (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI];
}

const PITCHED = {pitch: 60};
const EASTWARD = [[-150, -30], [150, 60]];
const BENT = [[-140, -90], [0, 40], [140, -90]];

const MAP_CASES: LineLabelCase[] = [
  {id: 'faces the viewer', layout: FACING},
  {
    id: 'faces the viewer far from the camera',
    line: [[-500, 500], [300, 800]],
    layout: FACING
  },
  {id: 'faces the viewer near the camera', line: [[-120, -200], [60, -240]], layout: FACING},
  {
    id: 'faces the viewer around a bend',
    line: BENT,
    layout: {...FACING, 'text-field': 'Around a wide bend', 'text-max-angle': 180}
  },
  {id: 'faces the viewer on a turned map', camera: {pitch: 60, bearing: 130}, layout: FACING},
  {
    id: 'faces the viewer and is not kept upright',
    line: [[150, 60], [-150, -30]],
    layout: {...FACING, 'text-keep-upright': false}
  },
  {
    id: 'faces the viewer with an anchor, an offset and a letter spacing',
    line: BENT,
    layout: {
      ...FACING,
      'text-size': 16,
      'text-anchor': 'left',
      'text-offset': [-2, -1.5],
      'text-letter-spacing': 0.2,
      'text-max-angle': 180
    }
  },
  {
    id: 'faces the viewer with a line that ends behind the camera',
    line: [[-20, 600], [-60, -950]],
    layout: {...FACING, 'text-offset': [4, 0]}
  },
  {
    id: 'faces the viewer with two lines of text',
    layout: {...FACING, 'text-field': 'Along a line\nof the map'}
  },
  {
    id: 'faces the viewer with one letter',
    line: [[150, 60], [-150, -30]],
    layout: {...FACING, 'text-field': 'F', 'text-size': 48}
  },
  {
    id: 'faces the viewer and is moved',
    layout: FACING,
    paint: {'text-translate': [60, 30]}
  },
  {id: 'has upright glyphs', line: BENT, layout: {...UPRIGHT_GLYPHS, 'text-max-angle': 180}},
  {
    id: 'has upright glyphs on a turned map without pitch',
    camera: {pitch: 0, bearing: 60},
    layout: {...UPRIGHT_GLYPHS, 'text-letter-spacing': 0.3}
  },
  {
    id: 'has turned glyphs on a map without pitch',
    line: BENT,
    camera: {pitch: 0, bearing: 20},
    layout: {'text-rotate': 50, 'text-letter-spacing': 0.3, 'text-max-angle': 180}
  },
  {
    id: 'has turned glyphs on the ground, far from the camera',
    line: [[-400, 400], [300, 560]],
    layout: {'text-rotate': -90, 'text-size': 40}
  },
  {
    id: 'has turned glyphs on the ground, near the camera',
    line: [[-160, -200], [60, -240]],
    layout: {'text-rotate': 90}
  },
  {
    id: 'lies on the ground and is moved toward the camera',
    line: [[-150, 200], [150, 290]],
    layout: {'text-letter-spacing': 0.3},
    paint: {'text-translate': [0, 400]}
  },
  {
    id: 'has turned glyphs on the ground and is moved toward the camera',
    line: [[-150, 200], [150, 290]],
    layout: {'text-rotate': 90, 'text-letter-spacing': 0.3},
    paint: {'text-translate': [0, 400]}
  },
  {
    id: 'has turned glyphs that face the viewer',
    layout: {...FACING, 'text-rotate': 60, 'text-letter-spacing': 0.3}
  },
  {
    id: 'has turned glyphs in two lines of text above the line',
    layout: {
      ...FACING,
      'text-field': 'Along a line\nof the map',
      'text-rotate': 180,
      'text-anchor': 'bottom'
    }
  },
  {
    id: 'has turned glyphs of two sizes',
    layout: {
      ...FACING,
      'text-field': ['format', 'Large', {'font-scale': 1.6}, ' and small', {}],
      'text-rotate': 180
    }
  },
  {
    id: 'has upright glyphs that are turned',
    layout: {...UPRIGHT_GLYPHS, 'text-rotate': -45, 'text-letter-spacing': 0.3}
  },
  {
    id: 'is turned about its anchor, and does not follow its line',
    layout: {'text-rotation-alignment': 'viewport', 'text-rotate': 50, 'text-offset': [0, 1]}
  }
];

/** The middle of this line is at 45 degrees east, 30 degrees north. */
const GLOBE_LINE = [[5, 30], [85, 30]];

const GLOBE_CASES: GlobeLabelCase[] = [
  {id: 'faces the viewer', center: [20, 20], layout: FACING},
  {
    id: 'faces the viewer on a tilted globe',
    center: [45, 10],
    zoom: 2.4,
    camera: {pitch: 50, bearing: -30},
    layout: FACING
  },
  {
    id: 'faces the viewer around a bend, turned around',
    center: [40, 25],
    line: [[82, 6], [45, 50], [8, 6]],
    layout: {...FACING, 'text-max-angle': 180, 'text-offset': [0, -1]}
  },
  {
    id: 'faces the viewer near the edge of the globe',
    center: [-6, 20],
    zoom: 2,
    line: [[28, 30], [62, 30]],
    layout: {...FACING, 'text-field': 'A line'}
  },
  {
    id: 'faces the viewer with a line that ends behind the globe',
    center: [-22, 20],
    zoom: 2,
    layout: FACING,
    isHidden: true
  },
  {
    id: 'has upright glyphs',
    center: [20, 10],
    line: [[8, 6], [45, 50], [82, 6]],
    layout: {...UPRIGHT_GLYPHS, 'text-max-angle': 180}
  },
  {
    id: 'has turned glyphs on the ground',
    center: [10, 40],
    line: [[45, 4], [45, 64]],
    layout: {'text-rotate': 60, 'text-letter-spacing': 0.2}
  },
  {
    id: 'far away is moved on the ground of a tilted globe',
    center: [11.25, 1],
    zoom: 3,
    camera: {pitch: 50, bearing: 0},
    line: [[3.25, 16], [19.25, 16]],
    paint: {'text-translate': [0, 100]}
  },
  {
    id: 'near the camera is moved on the ground of a tilted globe',
    center: [11.25, 1],
    zoom: 3,
    camera: {pitch: 50, bearing: 0},
    line: [[3.25, -7], [19.25, -7]],
    paint: {'text-translate': [0, 100]}
  },
  {
    id: 'has turned glyphs that face the viewer',
    center: [20, 20],
    layout: {...FACING, 'text-rotate': 60, 'text-letter-spacing': 0.2}
  }
];

async function getStyle(
  {layout, paint}: LineLabelCase,
  coordinates: number[][],
  source: Record<string, unknown> = {}
): Promise<any> {
  const {glyphs} = await loadReferenceStyle('ofm-positron');
  return {
    version: 8,
    glyphs,
    sources: {
      line: {
        type: 'geojson',
        data: {type: 'Feature', properties: {}, geometry: {type: 'LineString', coordinates}},
        ...source
      }
    },
    layers: [
      {id: 'background', type: 'background', paint: {'background-color': '#ffffff'}},
      {
        id: 'text',
        type: 'symbol',
        source: 'line',
        layout: {
          'symbol-placement': 'line-center',
          'text-field': 'Along a line',
          'text-font': ['Noto Sans Regular'],
          'text-size': 24,
          'text-allow-overlap': true,
          ...layout
        },
        paint: {'text-color': '#ff0000', ...paint}
      }
    ]
  };
}

describe('a label along a line of a map', () => {
  const scene: ReferenceScene = {
    id: 'line-label-alignment',
    style: 'ofm-positron',
    center: getMapPosition([0, 0]),
    zoom: MAP_ZOOM
  };

  test.each(MAP_CASES)('$id', async labelCase => {
    const {id, line = EASTWARD, camera = PITCHED} = labelCase;
    const style = await getStyle(labelCase, line.map(getMapPosition), {maxzoom: TILE_ZOOM});
    const reference = await renderMapLibre(structuredClone(style), scene, camera);
    const candidate = await renderBasemapLayer(style, scene, {}, camera);
    expect([...reference.problems, ...candidate.problems]).toEqual([]);
    await compareLabelShapes(reference.pixels, candidate.pixels, {
      output: OUTPUT ? `line-label-map-${id}` : null
    });
  }, 120_000);
});

describe('a label along a line of a globe', () => {
  const renderGlobe = createGlobeRenderer();

  test.each(GLOBE_CASES)('$id', async labelCase => {
    const {id, center, zoom = 1.7, line = GLOBE_LINE, camera, isHidden} = labelCase;
    const scene: ReferenceScene = {id: 'line-label-globe', style: 'ofm-positron', center, zoom};
    const style = {...(await getStyle(labelCase, line)), projection: {type: 'globe'}};
    const reference = await renderMapLibre(structuredClone(style), scene, camera);
    expect(reference.problems).toEqual([]);
    const [longitude, latitude] = center;
    const pixels = await renderGlobe(style, {longitude, latitude, zoom, ...camera});
    await compareLabelShapes(reference.pixels, pixels, {
      output: OUTPUT ? `line-label-globe-${id}` : null,
      isHidden
    });
  }, 120_000);
});
