// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Keep the page still when the pointer turns the wheel over an example. The map controller does
 * this only after the example has loaded; before that, the wheel would scroll the page.
 * Panels on top of the map keep their own wheel behavior.
 * @returns a function that removes the listener
 */
export function keepPageStill(host) {
  const handleWheel = event => {
    if (event.target === host || event.target.tagName === 'CANVAS') event.preventDefault();
  };
  host.addEventListener('wheel', handleWheel, {passive: false});
  return () => host.removeEventListener('wheel', handleWheel);
}
