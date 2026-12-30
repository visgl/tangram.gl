// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

/**
 * Chromium arguments for a browser that finds no other computer. A test that needs the network then
 * fails at once, and not only when a server does not answer.
 */
export const OFFLINE_BROWSER_ARGUMENTS = [
  '--host-resolver-rules=MAP * ^NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'
];
