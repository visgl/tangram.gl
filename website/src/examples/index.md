---
sidebar_position: 1
title: Examples
description: Runnable Tangram renderer and deck.gl integration examples.
---

{/*
tangram-layers
SPDX-License-Identifier: MIT
Copyright (c) vis.gl contributors
 */}


Explore the runnable Tangram integrations. Each example is a first-class Docusaurus
page, so the examples sidebar stays visible while you move between demos.

## @tangram.gl/basemap-layers

<div className="example-tile-grid">
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/map-view">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-map-view.webp" alt="" loading="eager" />
    <span className="example-tile__eyebrow">BasemapLayer</span>
    <strong>BasemapLayer</strong>
    <span>Draw a MapLibre style with deck.gl layers in a MapView or a GlobeView.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/split-view">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-split-view.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">BasemapLayer · MapLibre GL JS</span>
    <strong>MapLibre comparison</strong>
    <span>Compare BasemapLayer and MapLibre GL JS with the same style and camera.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/draped-terrain">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-draped-terrain.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">BasemapLayer · terrain</span>
    <strong>Draped on terrain</strong>
    <span>Drape the basemap on a 3D terrain of land and seabed, with deck.gl data layers in the same depth buffer.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/masked-by-data">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-masked-by-data.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">BasemapLayer · extension</span>
    <strong>Basemap masked by data</strong>
    <span>Mask, filter and restyle the basemap with a deck.gl data layer.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/custom-projection">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-custom-projection.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">CustomProjectionView · experimental</span>
    <strong>CustomProjectionView</strong>
    <span>Draw the basemap in UTM, Conus Albers or south polar stereographic coordinates.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/native-crs-raster">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-native-crs-raster.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">CustomProjectionView · experimental</span>
    <strong>Native CRS raster</strong>
    <span>Draw a Cloud Optimized GeoTIFF and the basemap in the coordinate reference system of the GeoTIFF.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/basemap-layers/terrain-contract">
    <img className="example-tile__image" src="/tangram.gl/img/examples/basemap-terrain-queries.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Terrain queries · offline</span>
    <strong>Terrain queries</strong>
    <span>Compare the physical and the displayed terrain height on a small offline mesh.</span>
  </a>
</div>

## @tangram.gl/tangram-layers

<div className="example-tile-grid">
  <a className="example-tile" href="/tangram.gl/examples/deck">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-mapview-perspective.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">TangramLayer</span>
    <strong>MapView perspective</strong>
    <span>deck.gl owns the pitched camera and supplies its matrices to the Tangram renderer.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-map-flat">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-mapview-flat.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">TangramLayer</span>
    <strong>MapView flat</strong>
    <span>An orthographic Web Mercator view using the same host-driven renderer contract.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-globe">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-globe.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">TangramLayer · experimental</span>
    <strong>GlobeView</strong>
    <span>Project Tangram’s vector-tile geometry onto deck.gl’s host-controlled globe.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-first-person">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-first-person.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Capability preview</span>
    <strong>FirstPersonView</strong>
    <span>Explore Tangram from deck.gl’s ground-aware first-person camera.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-projected">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-projected.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">OrthographicView · experimental</span>
    <strong>Projected basemaps</strong>
    <span>Worker-projected Equal Earth, Albers, equirectangular, Mercator and Web Mercator polygons and raster meshes.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-terrain">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-terrain.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Terrain reference · experimental</span>
    <strong>Mercator terrain</strong>
    <span>Mapterhorn elevation decoded by loaders.gl, rendered by deck.gl, with matching Tangram triangle queries.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-globe-terrain">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-globe-terrain.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">GlobeView · experimental</span>
    <strong>Globe terrain</strong>
    <span>Displaced global Mapterhorn elevation with zoom-aware 100× relief and physical-meter picking.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/deck-first-person-terrain">
    <img className="example-tile__image" src="/tangram.gl/img/examples/deck-first-person-terrain.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">FirstPersonView · experimental</span>
    <strong>FirstPerson terrain</strong>
    <span>Walk through loaded terrain with physical-height picking, bounded eye-centered streaming and a point-eye floor constraint.</span>
  </a>
</div>

## @tangram.gl/tangram-layers (WebXR)

<div className="example-tile-grid">
  <a className="example-tile" href="/tangram.gl/examples/webxr">
    <img className="example-tile__image" src="/tangram.gl/img/examples/webxr-globe.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">luma.gl experimental · WebXR</span>
    <strong>WebXR GlobeView</strong>
    <span>Render one Tangram scene into host-provided left- and right-eye framebuffers.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/webxr-map-view">
    <img className="example-tile__image" src="/tangram.gl/img/examples/webxr-mapview.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">luma.gl experimental · WebXR</span>
    <strong>WebXR MapView</strong>
    <span>Place a pitched Tangram basemap in physical space with a stereoscopic tabletop view.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/webxr-first-person">
    <img className="example-tile__image" src="/tangram.gl/img/examples/webxr-first-person.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">luma.gl experimental · WebXR</span>
    <strong>WebXR FirstPersonView</strong>
    <span>Stand at street level while Tangram uses per-eye first-person camera matrices.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/webxr-thor">
    <img className="example-tile__image" src="/tangram.gl/img/examples/webxr-thor.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Desktop gestures · WebXR</span>
    <strong>Thor gestures</strong>
    <span>Drive the shared logical view with webcam gesture intents in mono or stereo preview.</span>
  </a>
</div>

## @tangram.gl/tangram-renderer

<div className="example-tile-grid">
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/mapterhorn.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-mapterhorn.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">WebGL 2 · terrain POC</span>
    <strong>Mapterhorn hillshade</strong>
    <span>Terrarium elevation tiles shaded on the GPU, with OpenFreeMap water, roads and places.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-playground.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Playground</span>
    <strong>Classic playground</strong>
    <span>Edit schema-validated scene JSON, starting with animated TRON on live OpenFreeMap tiles.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/tron.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-tron.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Live vector · OpenFreeMap</span>
    <strong>TRON</strong>
    <span>Neon roads, glows, and animated highway traffic from the original style on live tiles.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/crosshatch.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-crosshatch.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Live vector · OpenFreeMap</span>
    <strong>Crosshatch</strong>
    <span>Texture and shader styling applied to live roads, buildings, and land features.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/local-basemap.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-local-streets.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Local data preview</span>
    <strong>Local streets</strong>
    <span>Bundled Manhattan features over a live OpenFreeMap vector basemap.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/local-tron.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-local-tron.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Local data preview</span>
    <strong>TRON preview</strong>
    <span>Bundled neon features over the full animated TRON style on OpenFreeMap.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/open-light-vector.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-open-light.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Live vector · OpenFreeMap</span>
    <strong>Open light map</strong>
    <span>A light vector basemap with live streets, buildings and labels.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/open-streets-vector.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-open-streets.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Live vector · OpenFreeMap</span>
    <strong>Open street map</strong>
    <span>An OpenFreeMap street map with vector labels and landmarks.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/projection-morph.yaml#4/39/-96">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-projection-morph.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Shader projection</span>
    <strong>Albers projection morph</strong>
    <span>Watch an animated Albers ↔ Mercator morph without replacing the host camera.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/simple.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-simple.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Style</span>
    <strong>Simple</strong>
    <span>The compact starting point for learning scene sources, layers, and draw rules.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/bubble-wrap.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-bubble-wrap.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Style</span>
    <strong>Bubble Wrap</strong>
    <span>A colorful, playful map style with layered geometry and labels.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/walkabout.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-walkabout.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Style</span>
    <strong>Walkabout</strong>
    <span>A hand-drawn travel-map treatment for exploring expressive styling.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/refill.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-refill.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Style</span>
    <strong>Refill</strong>
    <span>A dense, high-contrast city map with detailed roads and labels.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/refill-blue-terrain.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-refill-blue-terrain.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Style</span>
    <strong>Refill Blue Terrain</strong>
    <span>A cool terrain variation of the Refill style.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/crosshatch-preview.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-crosshatch-preview.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Local data preview</span>
    <strong>Crosshatch preview</strong>
    <span>Bundled hatched features over the live OpenFreeMap crosshatch basemap.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/rainbow-buildings.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-rainbow-buildings.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Fragment shader</span>
    <strong>Rainbow Buildings</strong>
    <span>Colorful building surfaces driven by a fragment shader.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/popup-buildings.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-popup-buildings.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Vertex shader</span>
    <strong>Pop-up Buildings</strong>
    <span>Extruded building animation driven by a vertex shader.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/leaflet">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-leaflet.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">Leaflet</span>
    <strong>Leaflet integration</strong>
    <span>The packaged classic integration preserves Tangram’s historical Leaflet lifecycle.</span>
  </a>
</div>

## Tile loading formats

Compare a regular MVT tile service with MVT tiles stored in a PMTiles archive
and MapLibre Tile (MLT) tiles. All three use the optional loaders.gl worker
add-on and public demo data sources.

<div className="example-tile-grid example-tile-grid--compact">
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/loaders-mvt.yaml">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-loaders-mvt.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">MVT · TileJSON</span>
    <strong>OpenFreeMap vector tiles</strong>
    <span>A direct MVT baseline from the keyless OpenFreeMap planet tiles.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/loaders-pmtiles.yaml#15/43.769/11.256">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-loaders-pmtiles.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">MVT · PMTiles archive</span>
    <strong>Protomaps PMTiles</strong>
    <span>Load raw MVT tile bytes by Z/X/Y from one cloud-hosted archive.</span>
  </a>
  <a className="example-tile" href="/tangram.gl/examples/classic?scene=styles/loaders-mlt.yaml#4/47/10">
    <img className="example-tile__image" src="/tangram.gl/img/examples/renderer-loaders-mlt.webp" alt="" loading="lazy" />
    <span className="example-tile__eyebrow">MLT · Tile service</span>
    <strong>MapLibre Tile demo</strong>
    <span>Decode MapLibre's public MLT demo tiles with the optional worker.</span>
  </a>
</div>
