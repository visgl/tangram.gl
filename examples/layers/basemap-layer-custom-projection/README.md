<!--
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
-->

# BasemapLayer CustomProjectionView

Run `yarn workspace tangram-basemap-custom-projection-example start` from the repository root.

The example draws the OpenFreeMap Liberty style with `BasemapLayer` in a deck.gl
`_CustomProjectionView`. Choose the coordinate reference system in the panel:

- UTM zone 32N (`EPSG:32632`), at Munich.
- Conus Albers (EPSG:5070, as a PROJ string), at Washington.
- South polar stereographic (EPSG:3031, as a PROJ string), over Antarctica.

The tiles are Web Mercator tiles. They stop at 85.05 degrees south, so the area
around the pole shows the style background.

The view center stays in the area of use of each coordinate reference system,
and each projection has a lowest zoom. math.gl draws only the area of use of an
EPSG code, such as the 6 degrees of UTM zone 32N: outside it, the view is blank.
The south polar view draws far north of its area of use (south of 60 degrees
south), so its center can go up to the equator: a zoom at any point that it
draws keeps that point under the pointer.

No API key is required. Tiles and styles come from OpenFreeMap and need network access.
