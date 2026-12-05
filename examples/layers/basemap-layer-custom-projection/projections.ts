// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

export type ProjectionOption = {
  id: 'utm-32n' | 'conus-albers' | 'south-polar-stereographic';
  label: string;
  /** A CRS that math.gl resolves: an EPSG code it knows, or a PROJ string. */
  crs: string;
  center: [number, number];
  zoom: number;
  /** The area of use of the CRS, `[west, south, east, north]`. */
  areaOfUse: [number, number, number, number];
  /**
   * The bounds of the view center, `[west, south, east, north]`, when they are not the area of
   * use. The view center stays in them: the controller of `_CustomProjectionView` moves the view
   * center out of the projection when it zooms out around a point outside it. They must hold each
   * point that the view draws at its lowest zoom, or a zoom at that point stops at their edge.
   */
  centerBounds?: [number, number, number, number];
  /** The lowest view zoom. The controller of `_CustomProjectionView` has no lower limit. */
  minZoom: number;
  /**
   * `BasemapLayer`'s `projectedMaxStretch`, when the default does not draw out to the edge of the
   * area of use.
   */
  maxStretch?: number;
};

export const PROJECTION_OPTIONS: ProjectionOption[] = [
  {
    id: 'utm-32n',
    label: 'UTM zone 32N (EPSG:32632)',
    crs: 'EPSG:32632',
    center: [11.576, 48.137],
    zoom: 11,
    areaOfUse: [6, 0, 12, 84],
    minZoom: 2
  },
  {
    id: 'conus-albers',
    label: 'Conus Albers (EPSG:5070)',
    crs: '+proj=aea +lat_0=23 +lon_0=-96 +lat_1=29.5 +lat_2=45.5 +x_0=0 +y_0=0 +datum=NAD83 +units=m +no_defs',
    center: [-77.036, 38.907],
    zoom: 10.5,
    areaOfUse: [-124.79, 24.41, -66.91, 49.38],
    minZoom: 2
  },
  {
    id: 'south-polar-stereographic',
    label: 'South polar stereographic (EPSG:3031)',
    crs: '+proj=stere +lat_0=-90 +lat_ts=-71 +lon_0=0 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs',
    center: [0, -82],
    zoom: 2.4,
    areaOfUse: [-180, -90, 180, -60],
    // The view draws far north of the area of use: up to the equator, the view center follows a
    // zoom at any point that it draws.
    centerBounds: [-180, -90, 180, 0],
    minZoom: 0,
    // The scale grows steeply away from the pole: 16 draws the tiles out to latitude 60N, where
    // math.gl clamps the projection's positions.
    maxStretch: 16
  }
];

/** Keeps the view center in its bounds (see `centerBounds`) and the zoom at or above the lowest zoom. */
export function clampViewState<ViewStateT>(viewState: ViewStateT, projection: ProjectionOption): ViewStateT {
  const {center, zoom} = viewState as {center?: number[]; zoom?: number};
  const [west, south, east, north] = projection.centerBounds ?? projection.areaOfUse;
  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);
  return {
    ...viewState,
    ...(center && {
      center: [clamp(center[0], west, east), clamp(center[1], south, north), center[2] ?? 0]
    }),
    ...(zoom !== undefined && {zoom: Math.max(zoom, projection.minZoom)})
  };
}
