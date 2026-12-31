<!--
Tangram
SPDX-License-Identifier: MIT
Copyright (c) 2013-2016 Brett Camper and Mapzen
-->

# Changelog

All notable changes to the Tangram layers packages are documented here.

## Unreleased

- Draw the fog of the style's `sky` on the ground of a pitched `MapView` without
  `terrain`, as MapLibre GL JS 6.23 does, with the `atmosphere` prop of
  `BasemapLayer`. Set `fog-ground-blend` to 1 to remove it. The fog has new colors
  on a `terrain` too: it is a layer over the ground.
- Draw the atmosphere of a globe in `BasemapLayer` as light that adds to the
  ground, and start the sky of a map where the ground ends when this is above the
  horizon line, as MapLibre GL JS 6.23 does.
- Interpolate the elevations of a `color-relief` layer in the shader. Before, the
  filter of some GPUs, for example those of Apple, made teeth along the edges of
  the colors.
- Join every line of a feature for labels along lines, draw moved text on a line
  that turns straight back, and fit an icon to its text at each `icon-size`, as
  MapLibre GL JS 6.23 does.
- Draw all letters of a script with clusters, such as Devanagari and Thai, in the
  fonts of the browser, also with `glyphs`.
- Use version 27 of `@maplibre/maplibre-gl-style-spec` in `BasemapLayer`, as
  MapLibre GL JS 6.23 does. Styles can use the colors `oklab()`, `oklch()` and
  `color(display-p3 …)`, and the expressions `interpolate-oklab` and
  `interpolate-oklch`.
- Draw a `fill-extrusion-opacity` that depends on the feature, on its state, or on
  both the feature and the zoom, as MapLibre GL JS 6.20 does, on WebGL and WebGPU.
- Draw `fill-extrusion-ambient-occlusion-wall-intensity` and
  `fill-extrusion-ambient-occlusion-wall-radius` in `BasemapLayer`, as MapLibre
  GL JS 6.23 does, on WebGL and WebGPU. Walls get dark near the ground.
- Draw `ambient-color` and `ambient-intensity` of the style's `light` on the
  extrusions of `BasemapLayer`, as MapLibre GL JS does, on WebGL and WebGPU. A
  translucent `color` of the `light` gives less light. Before, its alpha had no
  effect.
- Apply `["pitch"]`, `["bearing"]` and `["distance-from-camera"]` in the `filter`
  of a `symbol` layer of `BasemapLayer` with the camera of each view, as MapLibre
  GL JS 6.23 does. A symbol that the filter hides does not collide. Before, the
  filter read 0, 0 and 1.
- Read `fill-rounded-corner-distance` in `BasemapLayer`, on WebGL and WebGPU. An
  arc replaces each corner of a fill, of its holes and of its outline, as in
  MapLibre GL JS 6.23.
- Draw the `multiply`, `screen`, `plus-lighter`, `exclusion` and `hard-light` modes of
  `fill-layer-blend`, `line-layer-blend` and `raster-layer-blend` in `BasemapLayer`, as
  MapLibre GL JS does. The other modes draw as `normal`.
- Read `sparse` of a `vector` source and of its TileJSON in `BasemapLayer`, as
  MapLibre GL JS 6.23 does. A tile that answers 404 is cut from the nearest
  ancestor that exists, at most 10 zoom levels up. Tiles share the requests of
  their ancestors. A source without `sparse` has the same requests as before.

## 10.0.0-beta.3

- Read `true` and `false` as the `filter` of a style layer in `BasemapLayer`, and
  a style `metadata` of each JSON type, as MapLibre GL JS does. Before,
  such a style did not load. The types `BasemapStyleLayer['filter']` and
  `BasemapStyle['metadata']` are wider.
- Use version 26 of `@maplibre/maplibre-gl-style-spec` in `BasemapLayer`, as
  MapLibre GL JS 6.13 does. Styles can use `semiliteral`, and a legacy function
  that fails at a feature gives the default value. Before, it stopped with an
  error. A filter that mixes legacy and expression syntax is an expression.
- Read an `icon-rotation-alignment` that depends on the data as `auto` in
  `BasemapLayer`, as MapLibre GL JS does. `getStyleView` reads the default of a
  `["global-state", name]` in `projection`.
- Draw the `background` of a `BasemapLayer` map in the complete view at a high zoom
  with a pitch. Before, some GPUs did not draw it at the top of the view: for
  example, 19 of 512 rows were empty at zoom 17.3 on an NVIDIA GPU with WebGL.
- Draw the fills and lines of a `BasemapLayer` without a line at longitude 180 in a
  `MapView` with `repeat: true`, as MapLibre does. Before, on WebGL, the background
  was visible between the two copies of the world.
- Draw the tile of zoom 0 of a `BasemapLayer` map only between longitude -180 and
  180. Before, its buffer drew the shapes near longitude 180 a second time.
- Draw a `background-pattern` of a `BasemapLayer` map only between longitude -180
  and 180. Before, with `repeat: true`, the pattern of one copy of the world could
  hide the shapes in the copy to the west.
- Draw `fill-extrusion-pattern` values from the data on the buildings of
  `BasemapLayer` with a `fill-extrusion-base` above 0. Before, such a layer
  stopped with an error.
- Draw the image of a `fill-extrusion-pattern` of `BasemapLayer` along the walls
  of a building in the same order and direction as MapLibre GL JS. Before, it
  started at another place on each wall. On a globe and in a projected view, it
  was also mirrored.
- Draw the pixels at the center of a blurred round cap or join with the correct
  color. Before, they were too dark on some GPUs.
- While tiles load, draw each pixel of the fills and lines of `BasemapLayer` from
  the tile with the highest zoom level, as MapLibre GL JS does. The same applies
  to circles, and to the extrusions of a map. Before, translucent layers were too
  dark where a tile of a lower zoom level was below the new tiles.
- In a projected view, draw the lines, fills and extrusions of `BasemapLayer` only
  inside the edges of their tiles, and each circle one time. Before, translucent
  features were too dark in the buffers of the tiles, and below new tiles.
- Make `TangramLayer` maps with many labels faster while the view moves. The
  label layout reads and places only the labels near the screen.
- Read `symbol-height-offset` and `symbol-height-anchor` in `BasemapLayer`, on
  WebGL and WebGPU. The labels and icons of points can be at a height above the
  ground or above sea level, as in MapLibre.
- Hide all layers of a `BasemapLayer` when `visible` becomes `false`, and draw all
  of them when it becomes `true`. Before, some layers kept the `visible` of an
  earlier render: most of a hidden basemap stayed in the view, and a basemap that
  started hidden had no labels. After an update, deck.gl now calls the new `onHover`
  and `onClick` of the basemap and of the layers of `insertLayers`.
- Draw the extrusions of a `BasemapLayer` in front of the ground of the next copy of
  the world, on a pitched map with `repeat: true`. Before, the background of that
  copy covered them.
- Draw a `fill-translate`, `line-translate` or `fill-extrusion-translate` of a
  `BasemapLayer` over longitude 180 on WebGL, in a `MapView` with `repeat: true`.
  Before, an offset to the east left a strip without shapes there.
- Draw the labels and icons of a `BasemapLayer` on each copy of the world in a
  `MapView` with `repeat: true`, as MapLibre GL JS does. Before, they were missing
  on one side of longitude 180, and a label over longitude 180 was cut.
- Publish the types of `@tangram.gl/tangram-layers/experimental/webxr` as
  declarations, and add the types of `@tangram.gl/tangram-renderer/style-schema`.
  Before, TypeScript applications with these imports had type errors.
- Fade the labels, icons and circles of a `BasemapLayer` behind the ground of a
  style's `terrain`, as MapLibre does. Before, the names of places behind a
  mountain drew over the mountain, and a circle disappeared at once.
- Draw the complete circles of a `BasemapLayer` on a style's `terrain`, as MapLibre
  does. Before, the ground hid a part of most circles, for example the lower half
  of a circle in a pitched view.
- Fade the edges and the blur of a highlighted circle in a subclass of
  `BasemapLayer` that sets `autoHighlight` on its tile layers. Before, the circle
  had a hard edge.
- Draw circles of a `BasemapLayer` that have a `circle-blur`, a paint that changes
  with the zoom, and two filters of the application (`DataFilterExtension` and
  `CollisionFilterExtension`). Before, they did not draw where a device has only 16
  vertex attributes.
- Order the circles of all tiles of a `BasemapLayer` by `circle-sort-key`, as
  MapLibre does. Before, the key ordered the circles within a tile only.
- Fix labels of `BasemapLayer` that stayed hidden. This occurred when the zoom
  left a text or a font before its glyphs loaded.
- Read `["global-state", name]` in the colors of `color-relief-color` of
  `BasemapLayer`. Before, a basemap with such a layer stopped with an error.
- Update labels faster when the visible tiles change. The text of a label is
  built once, not each time that it is read.
- Place the labels of `BasemapLayer` on a terrain at the height of the ground,
  where they draw. Before, labels collided at sea level: two labels could be at
  one place, and a label could be hidden without a label near it.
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
- Draw text and icons of `BasemapLayer` at their size at the zoom of each frame,
  as MapLibre GL JS does. Before, `text-size` and `icon-size` changed in steps
  of 0.25 zoom levels. Icons now collide at their size at the next integer
  zoom, as text does.
- Take the other layout properties of the symbols of `BasemapLayer` at the
  integer zoom, as the style specification says and MapLibre does. Before, zoom
  expressions in `text-offset`, `text-letter-spacing`, `text-field` and others
  changed in steps of 0.25 zoom. The labels are laid out again less frequently
  while the map zooms. In a view below zoom 0, they use zoom 0.
- Draw the color, the opacity and the halo of the text and icons of
  `BasemapLayer` at the zoom of each frame, as MapLibre GL JS does, when they
  depend on the zoom only. Before, they changed in steps of 0.25 zoom levels.
  Text and icons with an opacity below 0.1 are not drawn, as in MapLibre GL JS.
- Move an extrusion of `BasemapLayer` on a terrain by `fill-extrusion-translate`
  on WebGL, as in MapLibre. Before, it stayed at its original place.
- Draw the heatmap points of a `BasemapLayer` that are on the west or north edge
  of a tile without a buffer. Before, on a globe and in a projected view, some of
  these points were not there.
- Do not draw the fills and lines of `BasemapLayer` in the paint of an earlier zoom
  while tiles wait for a zoom step. Before, for example, the width of a line went
  back for some frames.
- Pick text along a line with an opacity of 0 on WebGPU, as on WebGL.
- Draw the opacity and the color adjustments of raster layers, `circle-translate`,
  `fill-extrusion-translate`, `text-translate`, `icon-translate`, and the opacity,
  the translation and the SDF color of a `fill-pattern` in `BasemapLayer` at the
  zoom of each frame, as MapLibre GL JS does. Before, they changed in steps of
  0.25 zoom levels.
- Draw `background-color`, `background-opacity`, `fill-extrusion-color`,
  `fill-extrusion-opacity`, `heatmap-intensity`, `heatmap-opacity` and
  `heatmap-radius` in `BasemapLayer` at the zoom of each frame, as MapLibre GL JS
  does. Before, they changed in steps of 0.25 zoom levels.
- Release the old rows of the shared line and outline draws of `BasemapLayer`.
  Before, the memory grew by some megabytes each time the map moved away from
  its tiles and back.
- Draw the lines and the outlines of fills of `BasemapLayer` with
  `clipByInstance: true` on WebGL. Before, their shader was invalid.
- Draw the labels and the heatmaps of `BasemapLayer` when the number of views goes
  back to an earlier one, for example from two views to one. Before, they could
  stay away.
- Draw each Chinese, Japanese or Korean character of the labels once, not each
  time that a label layer uses it. The first zoom on a map has less work.
- Keep the empty lines of the labels of `BasemapLayer`, as MapLibre does.
  Before, a label with a line break before its text was half a line too high,
  for example the places without a Latin name in the OpenFreeMap Liberty style.
  An icon with `icon-text-fit` did not cover the empty line.
- Bend text with line breaks along the line that it follows, as MapLibre does.
  Before, `BasemapLayer` drew such a label straight.
- Draw the sections of a `format` expression in `text-field` of `BasemapLayer`
  with their `font-scale`, `text-color` and `vertical-align`, as in MapLibre.
  Before, all the text had the size and the color of the label. The Americana
  style uses `font-scale` for the local names of places.
- Do not update the labels of a `BasemapLayer` when a new object in a prop gives
  them the same values, for example a new `featureState` that they do not read, or
  a new `insertLayers` list. With the Liberty style, such an update takes 35 % to
  44 % less time.
- Draw each label of `BasemapLayer` in its own `text-font`, when the style has
  `glyphs`. Before, a `text-font` that depends on the data used the font of the
  first label for all labels of the layer. Sections of a `format` expression
  can also have a `text-font`.
- Draw the images of a `format` expression in `text-field` of `BasemapLayer`,
  for example the shield of a road in its name, as in MapLibre. Before, the
  label had its text only.
- Draw the characters of a glyph range that does not load with the fonts of the
  browser, as MapLibre does. Most glyph servers have no files for emoji and
  other characters above U+FFFF, for example. Before, these characters were not
  drawn. Chinese, Japanese and Korean characters now use the fonts that
  `text-font` names, and not only `sans-serif`.
- Draw each grapheme cluster of a label as one shape, as MapLibre does: a letter
  with its marks, a syllable of Khmer, Devanagari or Burmese, or an emoji
  sequence. Before, `BasemapLayer` drew each code point alone, with the marks
  next to the letters. A cluster counts as one character for line breaks, letter
  spacing, collisions and labels along lines.
- Break the lines of labels between the words of scripts without spaces, such as
  Thai, Lao, Khmer and Burmese, as MapLibre does. Before, these labels stayed on
  one line.
- Keep the glyphs of a style's `glyphs` apart in the font atlas of a
  `BasemapLayer` label. Before, a glyph that starts more than 3 pixels to the
  left of its place, such as an accent, erased a part of the glyph before it. A
  glyph that starts more than 3 pixels to the right lost its right edge.
- Draw the labels of a `BasemapLayer` tile with more than 100,000 labels in one
  style layer. Before, the label layer stopped with an error.
- Draw the labels of `BasemapLayer` with the font files of `font-faces` in the
  style, as MapLibre does. Each file loads when a label first needs one of its
  characters. The `onError` prop receives a file that fails.
- Draw the characters of labels that the fonts of the browser draw, such as
  Chinese or Japanese ones, at the places of MapLibre. Before, they were 2% of
  the text size too low and too far to the right.
- Draw the outlines of the fills `water`, `landuse_pitch` and `landuse_school` of
  a `BasemapLayer` map on WebGPU. Their shader had an error, so WebGPU did not
  draw them and rejected one frame.
- Fix the polygon outlines of `BasemapLayer` in map views on WebGPU. New tiles
  could need more space than the buffer had, and WebGPU rejected the data. This
  fault was new in 10.0.0-beta.2.
- Change the `light` and the `sky` of a `BasemapLayer` style over the style's
  `transition`, as MapLibre GL JS does, and read `["global-state"]` in them.
  Before, a new `light` or `sky` applied at once, and the two did not read the
  `globalState` prop.
- Change the paint values that read the `globalState` prop of `BasemapLayer` over
  the style's `transition` (300 ms by default), as MapLibre GL JS does. Before,
  they changed at once. For a change at once, set `"transition": {"duration": 0}`
  in the style, without a `<property>-transition`. Data-driven values, and
  properties without a transition in the style specification, still change at
  once.
- Correct the paint transitions of `BasemapLayer` as in MapLibre GL JS. The
  hillshade colors interpolate, and a transparent color keeps its RGB. When a new
  style removes a `fill-outline-color` that is not data-driven, the outline takes
  the color of the fill at once. A style layer with another `source` or
  `source-layer` also draws at once.
- Draw the poles of a globe with a `terrain` in `BasemapLayer`. Before, there
  was a hole at each pole.
- Draw the layers up to longitude 180° on a globe with a `terrain` in
  `BasemapLayer`. Before, a strip on each side had the colors of the opposite
  edge of its tile.
- Draw the fog of a style's `sky` on its `terrain` in `BasemapLayer`, as
  MapLibre GL JS does. Set the `atmosphere` prop to `true`, and tilt the map to
  more than 60 degrees.
- Draw every line of a `BasemapLayer` on WebGPU with a deck.gl `MaskExtension`,
  a `TerrainExtension` and shadows, also with all three together. Before, many
  lines used more vertex outputs than WebGPU permits, and the frame was empty.
  The values of deck.gl's path shader and of all extensions now share them.
- Draw the `fill-pattern` and the `fill-extrusion-pattern` of a `BasemapLayer` on
  WebGPU with a terrain and the shadows of a deck.gl light. Before, the shaders
  had more uniform buffers than WebGPU permits, and the frame was empty. A moved
  pattern with a terrain and a deck.gl `MaskExtension` had the same fault.
- Read `line-round-limit` in `BasemapLayer`, on WebGL and WebGPU. A round join
  with a miter shorter than the limit is a miter, as in MapLibre. The default
  limit is 1.05, so round joins at shallow turns are miters now.
- Draw dashed lines and lines with a pattern of `BasemapLayer` on WebGPU with a
  mask, a terrain, shadows and a `DataFilterExtension` together, also in a
  `GlobeView` or with a `line-translate`. Before, such a line used 13 or more uniform buffers in a shader
  stage, and WebGPU guarantees 12.
- Slant the ends of the dashes of a `BasemapLayer` toward the line of the join at
  a corner, as MapLibre does. Before, a dash ended straight across its segment.
- Fade the cut edge of a `bevel` join of a line with `line-blur`, as MapLibre
  does. Before, this edge was sharp in a line without an offset and a gap.
- Draw a line of `BasemapLayer` with a `line-pattern` and an offset or a gap with
  an extension of the application that adds one vertex attribute, such as
  `DataFilterExtension({filterSize: 1})`. Before, the line used more vertex
  attributes than a device has. A warning now names the lines that do not fit.
- Draw `line-gradient` and `line-pattern` around the corners of a line as
  MapLibre does. Before, the colors and the images of two segments did not meet
  along the line of their join.
- Draw `line-gradient` and `line-pattern` in projected views. Before, a line had
  one color there.
- Draw more line properties of `BasemapLayer` together. Lines with dashes or a
  pattern keep the `line-blur` of each feature with an offset or a gap, and lines
  with a gradient keep their dashes with an offset or a gap.
- Draw a line of `BasemapLayer` with `line-gap-width` as one stroke with a hole,
  as MapLibre does. Before, the outer line had a break at `round` and `bevel`
  joins, and each of the two lines had its own `line-pattern` image.
- Draw `line-offset`, `line-gap-width`, `line-blur`, `line-translate` and
  `fill-translate` of `BasemapLayer` at the zoom of each frame, as MapLibre does,
  with the widths, colors and opacities of these lines and fills. Before, they
  changed in steps of 0.25 zoom, and a casing with `line-gap-width` did not fit
  its road between two steps. Style layers with the same `line-blur` now draw
  together, so a style with many of them draws faster.
- Make the distant lines of a `BasemapLayer` in a tilted view, and the lines near
  the horizon of a globe, as strong as in MapLibre. Before, they were too faint on
  WebGL and too strong on WebGPU. Lines with an offset or a gap were too strong on
  both.
- Draw the colors and the widths that `getStyleLayerProps` of `BasemapLayer` gives
  to a fill or a line. Before, WebGL drew the color of the style, and multiplied
  `lineWidthMinPixels` by the width of the line.
- Cross-fade the dashes of a `BasemapLayer` line between integer zooms, and scale
  them with the map between integer zooms, as MapLibre does. Before, the dashes
  kept their size on the screen and changed at once at an integer zoom. The ends
  of the dashes are now as soft as in MapLibre. Dashed lines without a
  `line-gradient` also draw with an extension of the application that adds one
  vertex attribute, such as `DataFilterExtension({filterSize: 1})`.
- Cross-fade the images of `line-pattern` and `fill-extrusion-pattern` of
  `BasemapLayer` between integer zooms, as MapLibre does. Before, an image changed
  at once at an integer zoom.
- Keep the zoom of a `BasemapLayer` in a `_CustomProjectionView` while the view
  moves at an integer zoom, for example in `EPSG:3857`. Before, a rounding error
  changed it to the zoom below and back again and again.
- Fix changes of a style that give a line, a fill or a circle other paint
  properties, for example a `line-gradient`, a `fill-pattern` or a `circle-blur`.
  Before, some of them raised an error or left the old values on the map.
- Fix changes of a style that give a layer another `type` and the same `id`, for
  example `color-relief` and then `hillshade`. Before, some of them raised an
  error or drew a wrong map.
- Draw no label at the point features of a `BasemapLayer` symbol layer with
  `symbol-placement: line` or `line-center`, as in MapLibre. Before, the
  Americana style showed the names of road junctions at low zooms.
- Draw translucent layers on a style's `terrain` in `BasemapLayer` with the
  colors that they have without it. Before, a flat surface under the terrain drew
  them again.
- Hide the skirts of the `terrain` tiles behind the flat ground where the
  `raster-dem` source of `BasemapLayer` ends. Before, they covered it.
- Hide a building behind a mountain of the `terrain` in `BasemapLayer`, also
  when no layer is draped on the mountain.
- Give the point on the `terrain` of `BasemapLayer` for each pick. Before, the
  point was at sea level in a copy of a repeated world. It was on the far slope of
  a mountain above the horizon. At high latitudes, it was some pixels away.
- End a line of a `BasemapLayer` label after each ideographic character where
  MapLibre GL JS can end it. Before, a line did not end after the Japanese
  symbols in squares and circles, such as 🈁 and 🉐.
- Make a zoom on a `BasemapLayer` smoother on slow computers. At a style zoom
  step, the layer updates the tiles and then the labels in a few frames, not
  all in one long frame.
- Draw the fills, lines and patterns on a `terrain` of a `BasemapLayer` with
  their sizes in pixels, as MapLibre GL JS does. Before, a line had about half
  of its width at most zooms, and was up to 8 times too wide far above the
  `maxzoom` of the `raster-dem` source, with blurred edges. A pick now finds
  lines and fills on a `terrain` also from zoom 11.5. While the map zooms, each
  frame draws the textures of a few tiles of the `terrain`, not of all tiles. A
  still view no longer draws them in each frame. Before, a `GlobeView` did this,
  and a `MapView` with dashed lines or patterns.
- Turn the light of a `hillshade`, and the offset of a `fill-translate` or
  `line-translate` with the anchor `viewport`, with the view on a `terrain` of a
  `BasemapLayer`, as MapLibre GL JS does.
- Draw the labels along lines of a `BasemapLayer` at the same places as MapLibre
  GL JS when the view zooms in past the last zoom of a vector source.
- Make the frames of a `BasemapLayer` on a terrain shorter. When the textures of
  the terrain show the tiles of fills, lines, rasters, hillshades and color
  reliefs, a frame does not draw these tiles one more time. Before, it did the
  CPU work of these draws for no pixels.
- Draw the labels along lines of a `BasemapLayer` on the sphere of a globe, as
  MapLibre GL JS does. Each glyph follows the line, and the text ends at the
  horizon. Before, these labels were straight, faced the viewer and went over the
  edge of the globe. Labels along lines with more than one line of text also
  follow their line, on a map and on a globe, and need only the length of their
  longest line.
- Draw the labels along lines of a `BasemapLayer` with
  `text-pitch-alignment: viewport` to face the viewer on a pitched map and on a
  globe, as MapLibre GL JS does. Each glyph has its place on the line as the view
  draws the line. Before, this text lay on the ground of a pitched map and was
  straight on a globe. Keep each glyph along a line upright with
  `text-rotation-alignment: viewport-glyph`. Turn each glyph of text that follows a
  line about its own center with `text-rotate`. Before, these values did not change
  the glyphs along a line. Keep the distances between these glyphs where
  `text-translate` moves the text on a map with a pitch and on a globe.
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
- Draw the image of the next zoom where a `fill-pattern` or a
  `fill-extrusion-pattern` of `BasemapLayer` depends only on the zoom and the
  sprite does not have the image of this zoom. Before, nothing was drawn.
  MapLibre GL JS also draws this image at an integer zoom and after a zoom out,
  but not after a zoom in.
- Decode the vector tiles of `BasemapLayer` in a worker of the package on a globe,
  in a projected view and in applications with `onTileLoad` or `onViewportLoad`.
  Before, the worker came from `unpkg.com`. An application without access to this
  host drew no vector tiles there.
- Draw an SDF image of a `fill-pattern` in the `fill-color` of `BasemapLayer`, as
  in MapLibre. Before, the fill showed the colors of the image.
- Read `["feature-state"]` from the `featureState` prop of `BasemapLayer` in the
  colors, opacities and halos of `symbol` layers too, as MapLibre does. Before,
  each state was empty there.
- Draw the outline of a `BasemapLayer` fill with its `fill-pattern` when the style
  has no `fill-outline-color`, as MapLibre does. Before, such a fill had no outline.
- Start the images of a `fill-pattern` of `BasemapLayer` at the north edge of the
  world, as MapLibre GL JS does. Before, they were up to one image height away.
- Draw the images of a `background-pattern` of `BasemapLayer` on a globe at the same
  places as MapLibre GL JS. Before, they were far away at high zooms.
- Draw the images of a `fill-pattern` of `BasemapLayer` on a globe at the same places as
  MapLibre GL JS, also at high latitudes. Before, the images had a bend there.
  `fill-translate` also moves them on a globe. On WebGL, the outline of the fill has the
  image of the fill past longitude 180° too, in a view without a pitch.
- Draw the outline of a translucent `BasemapLayer` fill in one color where it
  crosses the edge of a tile on a map. Before, two tiles drew the pixels there.
- Read `clusterProperties` and `filter` of a `geojson` source of `BasemapLayer`,
  an object `promoteId`, and the source layer `_geojsonTileLayer`, as in MapLibre.
  Before, the two properties and the object were ignored: a source with a
  `filter` can draw fewer features now. A layer with that source layer was empty.
- Send the points of a large `geojson` source to the worker in smaller parts.
  Before, the copy of 100,000 points stopped the main thread for about 0.4 s.
- Draw the outline of a `BasemapLayer` fill over a deck.gl layer on the ground in a
  pitched view. Before, the ground hid a part of the outline.
- Draw the dashes and the `line-pattern` images of a `BasemapLayer` line layer at
  the places of MapLibre on the outline of a polygon too, for example on the parks
  of OpenFreeMap Liberty. Before, they were at other places along the outline.
- Draw `line-pattern` and `line-gradient` of `BasemapLayer` on a globe as MapLibre
  GL JS does. Before, the images of a line were up to 3 times too short.
- Draw the patterns of `BasemapLayer` in a projected view in the size of the Web
  Mercator map of the same scale. Before, they were too large away from the equator.
- Start `@tangram.gl/tangram-renderer` and `@tangram.gl/tangram-layers` in
  webpack applications. Before, the page stopped with
  "`__filename is not defined`". The workers of `@tangram.gl/basemap-layers`
  failed for the same reason, and the main thread did their work.
- Read `fill-layer-opacity` and `line-layer-opacity` in `BasemapLayer`, on WebGL
  and WebGPU. The layer fades as one image, as in MapLibre: it is not darker
  where two opaque features overlap.
- Draw translucent buildings of `BasemapLayer` as MapLibre does, on WebGL and
  WebGPU. With a `fill-extrusion-opacity` below 1, only the closest surface
  draws. Before, the walls and buildings behind a building showed through it,
  and the buildings were less transparent than the style says.
- Fix fully transparent fills on a globe. `BasemapLayer` drew them as opaque
  black areas, for example the water of the Carto Positron style.
- Fix labels of `BasemapLayer` that were drawn more than one time on a globe and in
  a projected view. Each tile drew the labels of the points in its buffer too. Near
  the edges of tiles, texts and translucent icons that can overlap were darker, and
  a label with `text-variable-anchor` was there two times.
- Draw the outline of a `BasemapLayer` fill on the same pixels as MapLibre GL JS.
  Before, some pixels of an outline were one pixel away, for example the green dots
  at the edges of parks at low zooms.
- Draw a `raster` source of a `BasemapLayer` from the zoom at which its tiles have
  the `minzoom` of the source, as MapLibre does. Before, nothing drew until the
  view had that zoom: on a map, 1.5 zooms too late for tiles of 256 pixels.
- Move features on a globe as far as MapLibre GL JS does for the `*-translate`
  properties of `BasemapLayer`, and keep them on the sphere. Before, they were at
  the wrong place far from the center of the view.
- Keep the size of a `BasemapLayer` circle that `circle-translate` moves on a
  globe, and hide it by its moved place only.
- Use the height of a terrain for the circles of `BasemapLayer`: a circle with
  `circle-pitch-scale: viewport` has the correct size on high ground, and a circle
  that `circle-translate` moves has the height of the ground at its moved place.
- Move texts, icons and circles of `BasemapLayer` on a terrain with WebGL by
  `text-translate`, `icon-translate` and `circle-translate`. Before, these
  properties had no effect there.
- Draw the lines and fills of `BasemapLayer` on a globe only inside the edges of
  their tiles, as MapLibre GL JS does. Before, all fills were opaque, translucent
  lines were darker near the edges of tiles, and an outline of a polygon followed
  the end of each tile's buffer.
- Draw the extrusions of `BasemapLayer` on a globe at the edges of tiles as in
  MapLibre GL JS. Before, a building in the buffer of another tile drew two times,
  and a large polygon had walls where the buffer of a tile ends.
- Keep the holes of polygons open on a globe in a `BasemapLayer`. Before, the fill
  of a polygon could cover a part of a hole, or all of it, where a tile cuts it.
- Do not draw a fill of `BasemapLayer` with a `fill-opacity` of 0 and a color
  from the data. It was invisible, but it used time on the GPU. A pick finds its
  features as before, as `queryRenderedFeatures` of MapLibre GL JS does.
- Draw the circles and heatmaps of a `BasemapLayer` at the vertices of lines and
  polygons too, as in MapLibre. Before, these layers drew only points. If a layer
  must draw only points, filter its features by `["geometry-type"]`.
- Read the geometry of the features in the `within` and `distance` expressions of
  `BasemapLayer`, in filters, paint and layout, as in MapLibre. Before, `within`
  was always false, and `distance` gave no number.
- Move the heatmaps of a `BasemapLayer` to the height of the style's `terrain`, and
  read `["feature-state"]` in `heatmap-radius` and `heatmap-weight`.
- Hide the lines on the far side of the globe of a `BasemapLayer`. Before, parts
  of coasts and of other lines with short segments showed through the globe.
- Draw the tiles that deck.gl leaves out in some globe views of `BasemapLayer`.
  Before, these views had a hole or were empty, most often at latitudes above 60°.
- Hide the heatmap points behind the globe. Before, they were visible through it.
- Draw the point symbols of a line at the first vertex of each of its parts, as
  MapLibre GL JS does. Before, `BasemapLayer` drew one symbol at a vertex in the
  middle of the first part. Road shields at zooms 8 to 10 had other places.
- Draw the labels of a tile in a projected view also if a line or a polygon of
  the tile is past longitude 180. Before, the label layer stopped with an error.
- Pick a circle of a `BasemapLayer` also where it reaches over the edge of its
  tile.
- Draw and pick the buildings of a `BasemapLayer` also where they cover the ground
  of another tile in a pitched view. Before, buildings at the lower edge of the
  view were cut or missing.
- Draw the edges of circles in `BasemapLayer` as MapLibre does: inside the radius
  and one device pixel wide. Before, circles were half a pixel larger. `circle-blur`
  also fades the edge between the fill and the stroke, and can be more than 1.
- Draw the circles of `BasemapLayer` on a globe as MapLibre does. Before, the ground
  hid a piece of some circles near the center of the view, and circles with
  `circle-pitch-alignment: map` were flat.
- Report an `image` source that fails to load to the `onError` of `BasemapLayer`,
  and count it as loaded. Before, only the `onError` of the `Deck` received an
  error, without the source, and `isLoaded` stayed `false`. The image loads again
  with another `url`, `loadOptions` or `transformRequest`.
- Fade the raster tiles of a `BasemapLayer` into the new tile after a zoom out, as
  in MapLibre. Before, the page showed through the new tile while it faded in.
- Draw each pixel of a translucent raster layer of `BasemapLayer` from one tile.
  Before, a tile of a lower zoom showed through the new tiles while they loaded.
- Report a hidden `BasemapLayer` with a raster layer as loaded when its tiles are
  loaded. Before, `isLoaded` stayed `false` while `visible` was `false`, or while
  the `layerFilter` of the deck hid the layer.
- Fade the image of an `image` source of `BasemapLayer` in when it loads, over
  `raster-fade-duration`, as MapLibre does. Before, the image appeared at once.
- Take the layout of the lines, fills and circles of a `BasemapLayer` at the
  integer zoom, as the style specification says and MapLibre does. This is for
  zoom expressions in `line-cap`, `line-join`, `line-miter-limit` and the sort
  keys. Before, they changed in steps of 0.25 zoom. In a view below zoom 0,
  filters and layout use zoom 0.
- Draw the `video` sources of a style in `BasemapLayer`, as MapLibre GL JS draws
  them.
- Draw the icons of a `BasemapLayer` as sharp as MapLibre GL JS does. In a layer
  with an `icon-size` of 1 and no `icon-rotate`, an icon that faces the viewer has
  the same pixels as its image, if the images have the pixel ratio of the screen,
  and while the map does not zoom or turn and has no pitch. Before, each icon was a
  mix of these pixels, and a thin line was soft. Other icons do not show the next
  image of the sprite at their edges, and translucent edges are not darker. Faint
  pixels of an image are drawn too. An icon with an `icon-opacity` below 0.1 is not
  drawn.
- Draw the `raster` sources of a `BasemapLayer` in each view of a deck with the
  tiles of that view, and fade them in each view by itself. Before, a second view
  drew only the tiles of the first view, and could be empty. On a globe next to a
  map, the tiles follow the globe. Before, they were flat there at low zooms.
- Keep the characters of the absolute `url` of an `image` source. Before, `%25`
  became `%`, which can be the URL of another file.
- Draw up to 32 light sources of a `hillshade` layer with the `multidirectional`
  method in `BasemapLayer`. Before, only the first four were drawn.
- Update a `BasemapLayer` that a `layerFilter` draws only in a second view when
  that view changes. Before, it could keep the style layers of the old zoom, the
  symbol order of the old bearing, and a patterned background at the old place.
- Draw the images of the `raster`, `hillshade` and `color-relief` layers of a
  `BasemapLayer` on the pixel grid while a map rests, as MapLibre does. Before, a
  raster basemap was blurred at an integer zoom.
- Keep the raster tiles of `BasemapLayer` sharp far from the camera on a pitched map or
  globe, as MapLibre does, if the device has an anisotropic filter. Before, they were
  blurred. With `raster-resampling: nearest`, this applies to WebGL only.
- Draw the background of `BasemapLayer` when a projected view changes to a map or
  a globe. Before, deck.gl reported an error, and the background was missing. A
  `background-pattern` could keep the scale of the view before the change.
- Draw a `BasemapLayer` map flat again when its style loses its `terrain`, or
  when its view becomes a projected view. Before, the background disappeared, and
  the labels, circles and buildings stayed at the height of the last terrain. On
  a globe, the fills and lines also disappeared.
- Draw the fills, lines, circles and rasters after a `fill-extrusion` layer over
  its buildings in `BasemapLayer`, as MapLibre GL JS does. Before, the buildings
  hid them. On a `terrain`, they still hide the fills, lines and rasters. To keep
  a layer behind the buildings, put it before the `fill-extrusion` layer in the
  style.
- Draw the mountains of a style's `terrain` in front of its `sky` in
  `BasemapLayer`. Before, the sky covered the parts of a mountain that are above
  the horizon line.
- Read `fill-extrusion-rounded-corner-distance` in `BasemapLayer`, on WebGL and
  WebGPU. Arcs replace the corners of the buildings, and the light goes smoothly
  around them, as in MapLibre.
- Fix the light on the walls of the `fill-extrusion` layers of `BasemapLayer` on
  a globe. Away from the equator, walls that are not along a meridian or a
  parallel were too bright or too dark.
- Draw the tiles of `BasemapLayer` to the poles of a globe, as in MapLibre: the
  fills and the images at the edge of the Web Mercator tiles go on to the pole.
  Before, the north pole had a cap in a guessed color, for example a dark ellipse
  in styles without a water layer, and the south pole had only the background.
- Draw the images of raster tiles and hillshades at their correct places near
  the poles of a globe in `BasemapLayer`. Before, their edges had a zigzag shape.
- Compile fewer render pipelines for a `BasemapLayer` on a globe on WebGPU. The
  flat layers share one depth bias, as they already do in map views.
- Draw the text of `BasemapLayer` in the fonts of the browser at the same height
  as MapLibre GL JS. This is for styles without `glyphs`, and for the `fontFamily`
  prop. Before, the height depended on the font.
- Add the `poleColor` prop to `BasemapLayer`. It colors a cap at the north pole of a
  globe, in place of the fills and images that go on to the pole.
- Add `getStyleView`. It reads the `projection` and the initial camera of a style, to
  select the deck.gl view and its first view state.
- Correct a type of `BasemapLayer` that gave an error in TypeScript 5.9 when
  `skipLibCheck` is off.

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
