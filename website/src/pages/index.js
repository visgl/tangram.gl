// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import Layout from '@theme/Layout';
import Link from '@docusaurus/Link';
import CodeBlock from '@theme/CodeBlock';
import TronHeroBackground from '../components/TronHeroBackground';

const BASEMAP_LAYER_SNIPPET = `import {Deck, MapView} from '@deck.gl/core';
import {BasemapLayer} from '@tangram.gl/basemap-layers';

new Deck({
  views: new MapView(),
  initialViewState: {longitude: -122.4194, latitude: 37.7749, zoom: 12},
  controller: true,
  layers: [
    new BasemapLayer({
      id: 'basemap',
      style: 'https://tiles.openfreemap.org/styles/liberty'
    })
  ]
});`;

export default function Home() {
  return (
    <Layout title="tangram.gl" description="Tangram rendering and deck.gl basemap integration">
      <header className="hero hero--primary tron-map-effect">
        <TronHeroBackground />
        <div className="container tron-map-effect__content">
          <h1 className="hero__title">tangram.gl</h1>
          <p className="hero__subtitle">
            <a href="https://github.com/tangrams/tangram">Tangram</a> basemaps, reincarnated in the{' '}
            <a href="https://www.openvisualization.org/projects">vis.gl</a> pantheon
          </p>
          <div>
            <Link
              className="button button--secondary button--lg"
              to="/docs/basemap-layers/developer-guide/get-started"
            >
              Get Started
            </Link>
          </div>
        </div>
      </header>
      <main>
        <section className="container margin-vert--lg">
          <h2>BasemapLayer for deck.gl</h2>
          <p className="homepage-introduction">
            <code>BasemapLayer</code> from <code>@tangram.gl/basemap-layers</code> gives a deck.gl
            app a basemap. It reads a MapLibre or Mapbox style and draws the style with deck.gl
            layers. The app needs no second map library: deck.gl owns the view, the controller and
            the canvas.
          </p>
          <CodeBlock language="ts">{BASEMAP_LAYER_SNIPPET}</CodeBlock>
          <p>
            <code>BasemapLayer</code> supports a subset of the style specification. See{' '}
            <Link to="/docs/basemap-layers/developer-guide/style-specification-support">
              style specification support
            </Link>{' '}
            for each part. To move an app from react-map-gl or MapLibre, read{' '}
            <Link to="/docs/basemap-layers/developer-guide/replace-react-map-gl">
              Replace react-map-gl and MapLibre with BasemapLayer
            </Link>
            .
          </p>
        </section>
        <section className="container margin-vert--lg">
          <h2>Classic Tangram renderer</h2>
          <p>
            A luma.gl renderer for Tangram scene files, and <code>TangramLayer</code> to draw them in deck.gl. See{' '}
            <Link to="/docs/get-started/getting-started">Getting started</Link>.
          </p>
          <div className="row">
            <div className="col col--6">
              <h3>Two focused packages</h3>
              <ul>
                <li>deck.gl basemaps drawn from MapLibre and Mapbox styles</li>
                <li>a luma.gl powered basemap renderer</li>
              </ul>
            </div>
            <div className="col col--6">
              <h3>Fully Modernized</h3>
              <p>Tangram basemaps, but now using modern TypeScript, WebGPU and WebGL 2.</p>
            </div>
          </div>
        </section>
      </main>
    </Layout>
  );
}
