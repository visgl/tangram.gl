{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}

# What's new

## 10.0.0 (in development)

This line follows deck.gl 10. The packages are prereleases on npm, under the `beta` tag.
For each `BasemapLayer` change, see [What's new in basemap-layers](./basemap-layers/whats-new.md).

- The packages use deck.gl `10.0.0`, luma.gl `10.0.7`, math.gl `5.0.7` and loaders.gl
  `5.0.11`. The deck.gl peer range is `~10.0.0`, so deck.gl patch releases are accepted.

- `BasemapLayer` draws more of the MapLibre style specification: the root `terrain`,
  `state` and `global-state` expressions, `text-translate`, `icon-translate`,
  `fill-sort-key` and SDF icons with halos.

- `BasemapLayer` draws on WebGPU as on WebGL for more styles: zoom-dependent paint, line
  gradients and patterns, heatmaps, dashes, blur, halos and raster tile fades.

- Basemaps in a map view are faster. Workers decode vector tiles and triangulate fills,
  tiles share draws, and loaded tiles are built over several frames after a fast zoom.

- `BasemapLayer` loads tiles with deck.gl `_Tile2DLayer` and loaders.gl `Tileset2D`.
  `@deck.gl-community/layers` is no longer a peer dependency.

- In projected views, basemap tiles end at the antimeridian.

## 1.0.0-alpha.0 — vis.gl integration line

- `BasemapLayer` draws `fill-extrusion-pattern` on WebGL and WebGPU. The sprite
  image repeats on the roofs and along and up the walls, as in MapLibre GL JS, and
  the style's `light` shades it.

- `BasemapLayer` accepts a `poleColor` prop, the color of a cap at the north pole of a globe.

- Website examples lazy-load installed workspace modules through Docusaurus.
  Standalone Deck, WebXR, projected and terrain pages bundle their npm dependencies
  normally, without import maps, esm.sh or a separate math.gl asset build.

- The development stack uses deck.gl `10.0.0-alpha.3`, community `10.0.0-alpha.4`,
  luma.gl `10.0.0`, math.gl `5.0.5` and loaders.gl `5.0.3`, without legacy
  dependency resolutions. Published BVH conformance covers accepted-hit
  filtering and ray-distance rounding; the production terrain index is unchanged.

- Terrain ground drawing, physical queries and camera clearance can share the final
  worker triangles and temporal heights. Terrain field replacements stage complete
  mesh generations and start their morphs together; feature queries wait for worker
  selection tables. The globe terrain reference now offers styled OpenFreeMap draping
  with GPU-only relief changes, avoiding duplicate elevation-preview preparation.
  Separate query/staged-buffer limits and diagnostics accompany this experimental path.

- Experimental worker-side basemap draping adds physical heights and slope normals
  to polygons, extruded walls, roads, rasters and point/text anchors on WebGL 2 and
  WebGPU. Renderer/layer grid updates retain vector caches and animation time;
  coordinated height morphing, GPU-only exaggeration, preparation diagnostics and
  conservative no-data admission accompany the Map/FirstPerson examples.
  Stereo selection and mocked immersive cameras use the same displacement path.
  FirstPerson navigation also guards finite eye segments against loaded ridges.

- FirstPerson terrain adds standard deck navigation, bounded eye-centered streaming,
  physical-height screen picking and a point-eye floor constraint. XY meter offsets
  move both tile selection and elevation probes; missing terrain holds altitude.
  Canvas-relative picking routes offset Map/FirstPerson viewports without rebuilding
  unchanged geometry. Avatar collision and certified horizon coverage remain deferred.

- Terrain query collections add nearest-tile identities, finite trimmed sightlines,
  geographic elevation brackets and Mercator point-clearance constraints. Globe
  terrain exposes admitted-geometry probes and a pinned-target visibility inspector;
  no-data remains unknown rather than certified visible. Existing MapView target
  following uses the shared probe boundary. This is not continuous collision or draping.

- Terrain picking indexes can be warmed in cancellable cooperative chunks. The
  globe display stage warms them before publication when current-plus-staged
  acceleration fits, reports deferred warming, and keeps exact lazy/linear fallback.
  Near-first traversal prunes farther leaves while preserving physical height,
  accepted-face and equal-distance query results.

- Opt-in globe terrain display preparation cooperatively rescales vertices and
  builds matching query snapshots. The example publishes complete generations,
  cancels obsolete multiplier work and reuses CPU buffers through device changes;
  per-tile geometry copies remain indivisible.

- Globe terrain adds atomic display-memory admission and bounded lazy picking
  acceleration. Query geometry is retained once; a zero hierarchy budget keeps
  exact linear picking. Diagnostics report retained arrays and CPU update/pick time.
- Tangram source, renderer bundles, fixtures, and renderer tests now live in
  `modules/tangram-renderer`.
- The deck.gl adapter is a separate `@tangram.gl/tangram-layers` workspace. Both
  module packages remain private and unpublished.
- The renderer exposes luma.gl-backed `ClassicWebGLRenderer`, `Scene`, and
  `LumaDeviceRenderer` integration points while retaining the legacy default
  Tangram API.
- `HostFrame` separates shared geographic state from named render views and
  drives shared tile selection and per-eye rendering for stereo/WebXR hosts.
- `HostFrame.projection` identifies `web-mercator` and experimental `globe`
  frames without introducing a deck.gl dependency in the renderer. GlobeView
  matrices and visibility bounds now drive spherical WebGL 2 and WebGPU
  rendering while advanced culling and tessellation remain under development.
- The deck example is under `examples/deck/` and supports shared luma.gl
  WebGL and WebGPU devices, vector styles, and the animated TRON style.
- The opt-in [GlobeTerrainLayer](./api-reference/globe-terrain-layer.md) displaces
  spherical terrain from physical DEM grids. `globeTerrainExaggeration` defaults
  to 100 while the globe fits and fades to flat after one diameter doubling;
  explicit 1× retains physical scale. Prepared terrain samples/topology are reused
  through zoom and neighborhood changes, and detail selection waits for navigation
  to settle. The Mapterhorn globe
  example retains global coarse coverage while refining visible DEM tiles, stitches
  balanced 2:1 spherical edges and shares relief lighting and physical picking.
  High/Balanced/Fast detail controls expose a bounded footprint policy; source
  arrays, requests and leaf counts are limited separately. This is not basemap draping.
  Terrain mounts reuse bounded same-origin decoder workers, and the globe requests
  physical height grids without constructing unused Mercator topology. Diagnostics
  expose retained grid/mesh memory and decode/round-trip elapsed time.
  Globe mesh preparation now cooperates with animation-frame slices, pauses during
  navigation and swaps complete stitched snapshots atomically. A separate prepared
  template retention cap preserves current terrain on admission failure; CPU-slice
  diagnostics identify overruns without claiming a whole-GPU-memory or FPS budget.
- The opt-in `experimental/projected-basemaps` layer adds worker-side math.gl
  Equal Earth, regional Albers, equirectangular, ellipsoidal Mercator and Web
  Mercator projection for ground polygons, raster meshes, meter/pixel roads
  and screen-space-colliding point/text annotations in OrthographicView. See the
  [experimental projection contract](./developer-guide/projected-basemaps.md)
  for coverage, resource limits and deferred features.
- The repository uses Yarn workspaces and `@vis.gl/dev-tools` for bootstrap,
  Ocular/esbuild bundles, Vitest testing and Biome linting. Generated output is
  no longer committed; application bundles are ESM-only.
- OpenFreeMap supplies the default vector examples; NASA Blue Marble supplies
  overview imagery. Hosts display source-driven attribution.
- Renderer and example dependencies use luma.gl 9.4.2 with deck.gl 9.4.0,
  math.gl 5.0.0-alpha.18 and optional loaders.gl 5.0.0-alpha.11 adapters.
  The community playground uses loaders.gl 4.5.3; its Arrow dependency is
  patched to the same release to avoid the older package's stale 4.4 core peer.
- `BasemapLayer` draws the style's `sky` as MapLibre GL JS does: the sky and the
  horizon above a pitched map, and the sky and the atmosphere around a globe, on
  WebGL and WebGPU, when the `atmosphere` prop is `true`. The prop still
  defaults to `false`. A style without `sky` draws no sky. Fog is not drawn.

This is an alpha boundary. Renderer and adapter APIs may change before a
stable release.
