// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {readFileSync} from 'node:fs';
/* eslint-disable import/no-extraneous-dependencies */
import {expect, test} from 'vitest';
import {latest} from '@maplibre/maplibre-gl-style-spec';

const PAGE = new URL(
  '../../../docs/basemap-layers/developer-guide/style-specification-support.md',
  import.meta.url
);

/**
 * The property names in the first cells of the tables. A name such as `-anchor` after
 * `text-translate` is `text-translate-anchor`. After `circle-stroke-width`, `-color` replaces the
 * last part.
 */
function getDocumentedNames(markdown: string): Set<string> {
  const names = new Set<string>();
  for (const row of markdown.split('\n').filter(line => line.startsWith('|'))) {
    let base = '';
    for (const [, name] of (row.split('|')[1] || '').matchAll(/`([^`]+)`/g)) {
      if (name.startsWith('-')) {
        names.add(base + name);
        names.add(base.replace(/-[^-]+$/, '') + name);
      } else {
        base = name.replace(/^(layout|paint)\./, '').replace(/:.*/, '');
        names.add(base);
      }
    }
  }
  return names;
}

test('the support page has a row for each layout and paint property of the specification', () => {
  const names = getDocumentedNames(readFileSync(PAGE, 'utf8'));
  const specification = latest as unknown as Record<string, Record<string, unknown>>;
  const missing = Object.keys(specification)
    .filter(key => /^(layout|paint)_/.test(key))
    .flatMap(key => Object.keys(specification[key]))
    .filter(name => !names.has(name));
  expect([...new Set(missing)].sort()).toEqual([]);
});

test('the support page has a row for each root property of the specification', () => {
  const names = getDocumentedNames(readFileSync(PAGE, 'utf8').replace(/\[(`[^`]+`)\]/g, '$1'));
  expect(Object.keys(latest.$root).filter(name => !names.has(name))).toEqual([]);
});

test('the support page has one row for a property, not two rows that can differ', () => {
  const rows = readFileSync(PAGE, 'utf8').split('\n').filter(line => line.startsWith('|'));
  const names = rows.flatMap(row => {
    const written = (row.split('|')[1] || '').matchAll(/`([a-z]+-[a-z-]+)/g);
    return [...new Set([...written].map(([, name]) => name))];
  });
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);
  // This property has one row for `point`, and one for `line` and `line-center`.
  expect(repeated).toEqual(['symbol-placement']);
});
