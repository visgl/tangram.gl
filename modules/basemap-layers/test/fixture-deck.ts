// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Deck, type DeckProps, type View} from '@deck.gl/core';

// These tests compare rendered pixels. They do not need the browser to present each frame.
// Use a timer for this deck only. The animation loop still updates layers before every draw.
export class FixtureDeck<V extends View> extends Deck<V> {
  constructor(props: DeckProps<V>) {
    super(props);
    this.animationLoop?.setProps({
      animationFrameProvider: {
        requestAnimationFrame: callback => window.setTimeout(() => callback(performance.now()), 16),
        cancelAnimationFrame: id => window.clearTimeout(id)
      }
    });
  }
}
