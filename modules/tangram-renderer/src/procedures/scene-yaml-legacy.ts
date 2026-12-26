// Tangram
// SPDX-License-Identifier: MIT
// Copyright (c) 2013-2016 Brett Camper and Mapzen
// Copyright (c) 2026 vis.gl contributors

import {
    FAILSAFE_SCHEMA,
    Schema,
    binaryTag,
    boolCoreTag,
    floatYaml11Tag,
    intYaml11Tag,
    loadAll,
    mergeTag,
    nullYaml11Tag,
    omapTag,
    pairsTag,
    setTag,
    timestampTag
} from 'js-yaml';

/**
 * The value rules that Tangram scenes were written for: YAML 1.1 numbers, dates and `<<` merges.
 * Only `true` and `false` are booleans, because scene filters compare text such as `oneway: yes`.
 */
const SCENE_SCHEMA = new Schema([
    ...FAILSAFE_SCHEMA.tags,
    nullYaml11Tag,
    boolCoreTag,
    intYaml11Tag,
    floatYaml11Tag,
    timestampTag,
    mergeTag,
    binaryTag,
    omapTag,
    pairsTag,
    setTag
]);

/** Options of {@link safeLoad}. */
export type SafeLoadOptions = {
    /** Let a later duplicate key replace an earlier one, as `JSON.parse` does. */
    json?: boolean;
};

/**
 * Parse one YAML document with the value rules of Tangram scenes.
 * @param source YAML source.
 * @param options Parser options.
 * @returns The parsed value, or `undefined` for a source without a document.
 * @throws If the source is not valid YAML, or if it has more than one document.
 */
export function safeLoad(source: string, options: SafeLoadOptions = {}): any {
    // `load` rejects an empty source, but an empty scene file is not a syntax error.
    const documents = loadAll(source, {json: options.json, schema: SCENE_SCHEMA});
    if (documents.length > 1) {
        throw new Error('expected a single document in the stream, but found more');
    }
    return documents[0];
}

/**
 * Parse a Tangram scene.
 * @param source YAML scene source.
 * @returns Parsed YAML value; scene interpretation and schema validation are separate boundaries.
 */
export function parseSceneYamlLegacy(source: string): unknown {
    // Existing Tangram behavior allows duplicate keys despite the YAML specification.
    return safeLoad(source, {json: true});
}
