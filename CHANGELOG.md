<!--
Tangram
SPDX-License-Identifier: MIT
Copyright (c) 2013-2016 Brett Camper and Mapzen
-->

# Changelog

All notable changes to the Tangram layers packages are documented here.

## Unreleased

- Draw `fill-extrusion-pattern` values from the data on the buildings of
  `BasemapLayer` with a `fill-extrusion-base` above 0. Before, such a layer
  stopped with an error.
- Draw the pixels at the center of a blurred round cap or join with the correct
  color. Before, they were too dark on some GPUs.
- Make `TangramLayer` maps with many labels faster while the view moves. The
  label layout reads and places only the labels near the screen.
- Publish the types of `@tangram.gl/tangram-layers/experimental/webxr` as
  declarations, and add the types of `@tangram.gl/tangram-renderer/style-schema`.
  Before, TypeScript applications with these imports had type errors.
- Update labels faster when the visible tiles change. The text of a label is
  built once, not each time that it is read.
- Read `text-writing-mode` in `BasemapLayer`: labels at points in Chinese,
  Japanese and Korean can be written from top to bottom, as in MapLibre.
- Write Chinese, Japanese and Korean labels of `BasemapLayer` from top to bottom
  along steep lines, as MapLibre does. Before, the complete text turned with the
  line.
- Draw the punctuation and the symbols of Chinese, Japanese and Korean, and the
  full-width forms, with the browser's font in `BasemapLayer`, as MapLibre does.
  Before, they came from the `glyphs` of the style.
- Turn icons along lines with `icon-rotate` as MapLibre does when they face the
  viewer: `BasemapLayer` projects the direction of the line, then adds the
  rotation. `icon-keep-upright` now also applies to these icons.
- Read `icon-pitch-alignment` in `BasemapLayer`, and lay icons and point text
  with `map` pitch alignment on the ground for each rotation alignment, also
  on a globe. Before, they faced the viewer on a globe.
- Draw the symbols of `BasemapLayer` that can overlap in the order of
  `symbol-z-order` and `symbol-sort-key`, as in MapLibre. Before, the first
  symbol of the source was on top.
- Release the old rows of the shared line and outline draws of `BasemapLayer`.
  Before, the memory grew by some megabytes each time the map moved away from
  its tiles and back.
- Draw each Chinese, Japanese or Korean character of the labels once, not each
  time that a label layer uses it. The first zoom on a map has less work.
- Fix the polygon outlines of `BasemapLayer` in map views on WebGPU. New tiles
  could need more space than the buffer had, and WebGPU rejected the data. This
  fault was new in 10.0.0-beta.2.
- Draw every line of a `BasemapLayer` on WebGPU with a deck.gl `MaskExtension`,
  a `TerrainExtension` or shadows. Before, a dashed line with an offset or a gap
  used more vertex outputs than WebGPU permits, and the frame was empty.
- Draw no label at the point features of a `BasemapLayer` symbol layer with
  `symbol-placement: line` or `line-center`, as in MapLibre. Before, the
  Americana style showed the names of road junctions at low zooms.
- Make a zoom on a `BasemapLayer` smoother on slow computers. At a style zoom
  step, the layer updates the tiles and then the labels in a few frames, not
  all in one long frame.
- Draw the labels along lines of a `BasemapLayer` at the same places as MapLibre
  GL JS when the view zooms in past the last zoom of a vector source.
- Draw the text and the icons of a `BasemapLayer` at the size of MapLibre GL JS
  on a pitched map and on a globe. Symbols far from the camera are smaller, and
  symbols near it are larger, by half of the perspective of the map. The boxes in
  which labels collide change in the same way, and the width of a halo does not
  change. Before, the size changed by the full perspective, and the boxes kept one
  size.
- Place and turn a `BasemapLayer` symbol with `text-translate` or `icon-translate`
  at the place where it is drawn, as MapLibre GL JS does. Before, a symbol that was
  moved beyond the horizon of a globe was drawn past the edge of the globe, and it
  could hide other labels. Text that turns with the map could have a wrong angle.
- Draw text with a `text-translate` of a `BasemapLayer` on WebGPU with a terrain
  and the shadows of a deck.gl light. Before, the shaders had more uniform buffers
  than WebGPU permits, and the frame was empty.
- Draw each label of a `BasemapLayer` with its own `text-halo-color`,
  `text-halo-width` and `text-halo-blur`, without a limit. Before, a tile drew at
  most 8 different halos for each style layer, and it drew the other labels with
  the most common halo. One text sublayer now draws all the labels of a style
  layer, so labels with different halos overlap in the same order as labels with
  the same halo.
- Place symbols with `symbol-placement: line` or `line-center` along the rings of
  polygons, as MapLibre GL JS does. Also place the symbols of a line as near to
  each other as MapLibre GL JS when `symbol-spacing` is small. Before, polygons
  got no symbols, at least 16 pixels stayed free between two symbols, and
  `icon-size` changed the places of icons.
- Add the `stableLineLabels` prop to `BasemapLayer`. With `true`, labels along
  lines keep their places at the zooms past the last zoom of the source, and new
  labels appear between them. Before, each integer zoom moved them.
- Draw an SDF image of a `fill-pattern` in the `fill-color` of `BasemapLayer`, as
  in MapLibre. Before, the fill showed the colors of the image.
- Draw the outline of a `BasemapLayer` fill with its `fill-pattern` when the style
  has no `fill-outline-color`, as MapLibre does. Before, such a fill had no outline.
- Draw the outline of a translucent `BasemapLayer` fill in one color where it
  crosses the edge of a tile on a map. Before, two tiles drew the pixels there.
- Draw the outline of a `BasemapLayer` fill over a deck.gl layer on the ground in a
  pitched view. Before, the ground hid a part of the outline.
- Start `@tangram.gl/tangram-renderer` and `@tangram.gl/tangram-layers` in
  webpack applications. Before, the page stopped with
  "`__filename is not defined`". The workers of `@tangram.gl/basemap-layers`
  failed for the same reason, and the main thread did their work.
- Fix fully transparent fills on a globe. `BasemapLayer` drew them as opaque
  black areas, for example the water of the Carto Positron style.
- Draw the lines and fills of `BasemapLayer` on a globe only inside the edges of
  their tiles, as MapLibre GL JS does. Before, all fills were opaque, translucent
  lines were darker near the edges of tiles, and an outline of a polygon followed
  the end of each tile's buffer.
- Draw the circles and heatmaps of a `BasemapLayer` at the vertices of lines and
  polygons too, as in MapLibre. Before, these layers drew only points. If a layer
  must draw only points, filter its features by `["geometry-type"]`.
- Move the heatmaps of a `BasemapLayer` to the height of the style's `terrain`, and
  read `["feature-state"]` in `heatmap-radius` and `heatmap-weight`.
- Hide the heatmap points behind the globe. Before, they were visible through it.
- Pick a circle of a `BasemapLayer` also where it reaches over the edge of its
  tile.
- Report an `image` source that fails to load to the `onError` of `BasemapLayer`,
  and count it as loaded. Before, only the `onError` of the `Deck` received an
  error, without the source, and `isLoaded` stayed `false`. The image loads again
  with another `url`, `loadOptions` or `transformRequest`.
- Keep the characters of the absolute `url` of an `image` source. Before, `%25`
  became `%`, which can be the URL of another file.
- Draw the background of `BasemapLayer` when a projected view changes to a map or
  a globe. Before, deck.gl reported an error, and the background was missing. A
  `background-pattern` could keep the scale of the view before the change.
- Draw the mountains of a style's `terrain` in front of its `sky` in
  `BasemapLayer`. Before, the sky covered the parts of a mountain that are above
  the horizon line.
- Compile fewer render pipelines for a `BasemapLayer` on a globe on WebGPU. The
  flat layers share one depth bias, as they already do in map views.

## 10.0.0-beta.2

- Read scene files with `js-yaml` 5 from npm. Before, the renderer installed a
  fork of version 3.5.3 from GitHub. Scene values keep their types, with two
  exceptions. A fraction such as `-.5` is now a number, not text. A tab as
  indentation is now an error.
- Install `topojson-client` 3 from npm, not from a GitHub fork. With both changes, an
  install of the packages needs no Git access.
- Prepare the 3D buildings of `BasemapLayer` in the worker in projected views on
  WebGL. The long pause in the first zoom of these views is shorter.
- Use less GPU memory for the outlines of polygons in `BasemapLayer` map views on
  WebGL: 38 bytes for each vertex, not 62.
- Draw the center tile of `BasemapLayer` first more often on slow devices. There,
  the other tiles now wait up to 2 seconds for it, not 0.5 seconds.

## 10.0.0-beta.1

- Align with deck.gl 10.0.0 and luma.gl 10.0.7. The peer ranges are now
  `~10.0.0` for deck.gl and `~10.0.7` for luma.gl, so the packages accept
  patch releases of both. Before, they accepted one exact version only.
- Fix `BasemapLayer` in projected views at zoom 0: the ocean no longer covers
  the land. Lines and polygons of tiles at the antimeridian now end there.
- Fix `TangramLayer` maps that stopped before all tiles were shown. A label
  task that must wait now requests a frame.
- Add the `maximumResolution` option to `selectTerrainMeshResolution`, to limit
  the detail of the terrain mesh.

## 10.0.0-alpha.6

- Make fast zooms smoother in `BasemapLayer`. Fast devices build loaded tiles
  over several frames, and the main thread decodes fewer vector tiles again
  after a zoom.
- Fix fills on WebGPU in a map view: they now use the triangles from the fill
  worker. Before, the main thread triangulated the same polygons again.
- Shorten the first visit. Outline and line shape shaders project each point
  one time, and on WebGPU the shader data tables are in storage buffers.
- Do less work in each frame: place labels and check dash scales only when
  needed, and set the step mode of outline attributes one time.

## 10.0.0-alpha.5

- Fix `BasemapLayer` lines on WebGPU that used more than 16 inter-stage
  locations. Zoom paint, line blur, line shape and the path range clip use
  fewer vertex outputs. All line styles now fit without terrain, and dashed
  lines also fit next to a deck.gl `TerrainExtension` layer. Offset, pattern
  and gradient lines next to terrain can still pass the WebGPU limit.

## 10.0.0-alpha.4

- Align with deck.gl 10.0.0-rc.2, luma.gl 10.0.6, math.gl 5.0.7 and
  loaders.gl 5.0.11. `BasemapLayer` no longer imports `Tileset2D` from
  `@deck.gl/geo-layers`, so it works with deck.gl 10.0.0-rc.2.
- Load basemap tiles with deck.gl `Tile2DLayer` and loaders.gl `Tileset2D`.
- Draw more of the MapLibre style specification in `BasemapLayer`: the root
  `terrain`, `state` and `global-state` expressions, `text-translate` and
  `icon-translate`, and SDF icons with `icon-halo-color`, `icon-halo-width`
  and `icon-halo-blur`.
- Let basemap extrusions use deck.gl lights and shadows
  (`extrusionLighting: 'deck'`).
- Draw on WebGPU as on WebGL: zoom-dependent and composite paint, label
  placement and translation, line gradients, line patterns, pattern
  transitions, heatmaps, square caps, joins, dashes, blur, offset joins, text
  and icon halos, raster tile fades, and label icons in projected views.
- Make MapView basemaps faster: triangulate fills and decode and filter
  vector tiles in workers, share path, fill and outline draws across tiles,
  keep the rows of unchanged tiles, load and hand over tiles from the view
  center outward, reuse label layout and placement work, and keep only the
  label rows near a flat view.
- Fix fill polygons with more than 500 rings (triangulate at most 500, as
  MapLibre GL JS does), globe circles at shared tile edges, depth writes of
  labels and of the flat WebGPU background, and the global Tangram worker URL
  lookup.
- Accept loaders.gl patch releases in the peer and dependency ranges.

## 10.0.0-alpha.3

- Align with deck.gl 10.0.0-alpha.3, deck.gl-community 10.0.0-alpha.4,
  luma.gl 10.0.0, math.gl 5.0.5, and loaders.gl 5.0.3.
- Use the consolidated community geo-layers entry and current loaders.gl
  parser and tileset entry points.
- Preserve dashed-line rendering and verify projected raster, hillshade,
  and color-relief rendering against math.gl's wider UTM domain.

## 1.0.0-alpha.0

- Established the vis.gl-style workspace layout with renderer, layer, example,
  website, and development utility workspaces.
- Added the `@vis.gl/dev-tools`-based test, lint, coverage, and release command
  surface while retaining the renderer's dedicated Rollup build.
- Added package-entry smoke tests and a shared private test-utils workspace.
