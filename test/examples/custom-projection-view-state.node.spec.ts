// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

// The custom projection example clamps the view center after each controller update. The clamp
// must not stop a zoom at a point that the view draws.
import {describe, expect, test} from 'vitest';
import {
  _CustomProjectionController as CustomProjectionController,
  _CustomProjectionView as CustomProjectionView
} from '@deck.gl/core';
import {
  PROJECTION_OPTIONS,
  clampViewState,
  type ProjectionOption
} from '../../examples/layers/basemap-layer-custom-projection/projections';

const WIDTH = 1000;
const HEIGHT = 700;

function getProjection(id: ProjectionOption['id']): ProjectionOption {
  return PROJECTION_OPTIONS.find(option => option.id === id)!;
}

/** The view state after `steps` wheel steps at `pointer`, clamped as the example does. */
async function zoomAt(
  projection: ProjectionOption,
  pointer: [number, number],
  scale: number,
  steps: number
) {
  const view = new CustomProjectionView({id: projection.id, crs: projection.crs});
  await view.initialize();
  const makeViewport = (props: any) =>
    view.makeViewport({width: WIDTH, height: HEIGHT, viewState: props})!;
  const ControllerState = new CustomProjectionController({} as any).ControllerState as any;
  let viewState: any = {
    center: [projection.center[0], projection.center[1], 0],
    zoom: projection.zoom,
    width: WIDTH,
    height: HEIGHT
  };
  const start = makeViewport(viewState).unproject(pointer);
  for (let step = 0; step < steps; step++) {
    const props = new ControllerState({...viewState, makeViewport})
      .zoom({pos: pointer, scale})
      .getViewportProps();
    viewState = clampViewState({...viewState, center: props.center, zoom: props.zoom}, projection);
  }
  return {start, end: makeViewport(viewState).unproject(pointer), viewState};
}

describe('custom projection example view state', () => {
  test('zooms in at a point north of the polar area of use', async () => {
    const polar = getProjection('south-polar-stereographic');
    // A point near 53.5E 35S, in the south of Africa, which the view draws at its start zoom.
    const {start, end, viewState} = await zoomAt(polar, [850, 150], 2, 8);
    expect(start[1]).toBeGreaterThan(polar.areaOfUse[3]);
    expect(viewState.zoom).toBeGreaterThan(10);
    // The point stays under the pointer.
    expect(end[0]).toBeCloseTo(start[0], 2);
    expect(end[1]).toBeCloseTo(start[1], 2);
  });

  test('keeps the polar view center south of the equator when it zooms out', async () => {
    const polar = getProjection('south-polar-stereographic');
    const {viewState} = await zoomAt(polar, [990, 10], 0.5, 6);
    expect(viewState.center[1]).toBeLessThanOrEqual(0);
    expect(viewState.zoom).toBeGreaterThanOrEqual(polar.minZoom);
  });

  test('keeps the view center of UTM in its area of use', () => {
    const utm = getProjection('utm-32n');
    const clamped = clampViewState({center: [40, 50, 0], zoom: 1}, utm);
    expect(clamped.center).toEqual([12, 50, 0]);
    expect(clamped.zoom).toBe(utm.minZoom);
  });
});
