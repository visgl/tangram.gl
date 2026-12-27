// tangram-layers
// SPDX-License-Identifier: MIT
// Copyright (c) vis.gl contributors

import {Matrix4} from '@math.gl/core/matrix';
import type HostFrame from '../scene/host_frame';
import type {LabelMesh, LabelTile, MeshLabel} from './main-pass-types';
import {getGeographicProjectionProcedure, PROJECTION_CONSTANTS, projectGeographicPosition} from '../scene/projection_math';
import {resolveLabelPlacement} from '../map-logic/label-placement';
import type {ScreenLabelCandidate} from '../map-logic/label-placement';
import {areGeographicLabelCopies} from '../map-logic/label-identity';
import type {GeographicLabelAnchor} from '../map-logic/label-identity';
import {unionScreenBounds as unionBounds} from '../map-logic/screen-bounds';
import type {ScreenBounds} from '../map-logic/screen-bounds';
import type {TerrainSurfaceCollection} from '../selection/terrain_surface';

/** Settled surfaces retain only one eye signature and a bounded set of exact anchor results. */
const terrainVisibility = new WeakMap<TerrainSurfaceCollection, {eyes: string; results: Map<string, boolean>}>();

type Bounds = ScreenBounds;
/** One mesh range of a candidate, with the shared view of the vertex data of its mesh. */
interface CandidatePart {
    mesh: LabelMesh;
    record: LabelRecord;
    data: DataView;
}
/** One worker identity may have multiple atlas/outline mesh ranges. */
interface Candidate extends ScreenLabelCandidate, GeographicLabelAnchor {
    id: string;
    label: MeshLabel;
    tile: LabelTile;
    parts: CandidatePart[];
    boxes: Map<string, Bounds>;
    anchor: [number, number];
    height: number;
}
/** Immutable domain eligibility must survive later hide/show writes. */
const eligible = new WeakMap<LabelMesh, Map<MeshLabel, boolean>>();
/** What the layout needs to know of one label before it reads all its vertices. */
interface LabelRecord {
    id: string;
    linkedId?: string;
    label: MeshLabel;
    /** False when the worker put the label out of its domain. Such a label never shows. */
    eligible: boolean;
    height: number;
    /** Different anchors of the vertices, three numbers each. Absent when terrain moves the anchors. */
    anchors?: Float64Array;
    /** No vertex is farther than this from its anchor on screen, in CSS pixels, with the padding of the label. */
    radius: number;
    /** Whether this pass wrote the mask, so all vertices have the same value. */
    settled: boolean;
}
/** The records of one mesh, with the inputs that they came from. */
interface MeshRecords {
    source: LabelMesh['vertex_data'];
    labels: LabelMesh['labels'];
    globe: boolean;
    x: number;
    y: number;
    zoom: number;
    data: DataView;
    records: LabelRecord[];
}
/** Vertices do not move after the worker builds them, so one read is sufficient for all frames. */
const meshRecords = new WeakMap<LabelMesh, MeshRecords>();

/**
 * Lay out projected billboard candidates in CSS pixels before either eye draws.
 * One shared mask is collision-free in every eye, avoiding GPU buffer mutations
 * between queued stereo draws. Worker snapshots and source geometry stay immutable.
 * @returns Whether masks changed or pending label meshes were activated.
 */
export function layoutProjectedAnnotations(tiles: readonly LabelTile[], frame: HostFrame,
    {clockwiseRotation = false, terrainExaggeration = 1, terrainTransitionDuration = 0, terrainTime = performance.now(), terrainSurface}: {
        clockwiseRotation?: boolean;
        /** Same visual relief multiplier used by the terrain vertex shaders. */
        terrainExaggeration?: number;
        /** Per-mesh transition duration in milliseconds, matching the renderer. */
        terrainTransitionDuration?: number;
        /** Shared monotonic frame time, so both eyes and color agree during morphing. */
        terrainTime?: number;
        /** Exact ground generation about to draw; missing triangles never certify occlusion. */
        terrainSurface?: TerrainSurfaceCollection;
    } = {}): boolean {
    let terrainCache = terrainSurface && terrainVisibility.get(terrainSurface);
    const eyeSignature = frame.renderViews.map(view => `${view.id}/${view.camera.position.join(',')}/${Array.from(view.camera.view).join(',')}/${Array.from(view.camera.projection).join(',')}`).join(';');
    if (terrainSurface && terrainCache?.eyes !== eyeSignature) {
        terrainCache = {eyes: eyeSignature, results: new Map()}; terrainVisibility.set(terrainSurface, terrainCache);
    }
    const cameras = frame.renderViews.map(eye => {
        const matrix = frame.projection.type === 'globe' ? new Matrix4(Array.from(eye.camera.projection)) :
            new Matrix4(Array.from(eye.camera.projection)).multiplyRight(Array.from(eye.camera.view));
        return {eye, matrix, inverse: terrainSurface ? invertFrameMatrix(matrix) : undefined};
    });
    const globe = frame.projection.type === 'globe';
    const groups: {mesh: LabelMesh; tile: LabelTile; data: DataView; records: LabelRecord[]}[] = [];
    // Most labels of the resident tiles are off screen. Find the others with one check of each label.
    const near = new Set<string>();
    const links: LabelRecord[] = [];
    for (const tile of tiles) {
        const meshes = {...tile.meshes, ...tile.pending_label_meshes};
        for (const [style, parts] of Object.entries(meshes)) {
            // A resident proxy may no longer draw this style once its child labels are ready.
            if (tile.isProxy() && tile.shouldProxyForStyle?.(style) === false) continue;
            for (const mesh of parts) {
                if (!mesh.valid || !mesh.labels || !mesh.vertex_data || !mesh.vertex_layout.offset || mesh.vertex_layout.offset.a_shape === undefined ||
                    (mesh.vertex_layout.offset.a_projected_position === undefined && mesh.vertex_layout.offset.a_position === undefined)) continue;
                const {data, records} = getMeshRecords(mesh, mesh.labels, mesh.vertex_data, tile, globe);
                groups.push({mesh, tile, data, records});
                for (const record of records) {
                    const {linked} = record.label.container;
                    record.linkedId = linked === undefined || linked === null ? undefined : String(linked);
                    if (record.linkedId !== undefined) links.push(record);
                    if (record.eligible && cameras.some(({eye, matrix}) => isNearView(record, matrix, eye.viewport.width, eye.viewport.height))) near.add(record.id);
                }
            }
        }
    }
    // A label near the view can wait for the result of a linked label, so lay out both.
    for (let count = -1; links.length > 0 && count !== near.size;) {
        count = near.size;
        for (const {id, linkedId} of links) {
            if (near.has(id)) near.add(linkedId!);
            else if (near.has(linkedId!)) near.add(id);
        }
    }
    const uploads = new Set<LabelMesh>();
    const candidates = new Map<string, Candidate>();
    for (const {mesh, tile, data, records} of groups) for (const record of records) {
        const {id, label} = record;
        if (!near.has(id)) {
            if (writeMask(mesh, data, record, 0)) uploads.add(mesh);
            continue;
        }
        let candidate = candidates.get(id);
        if (!candidate) {
            const {position, layout} = label.container.label;
            const unitsPerMeter = 4096 * 2 ** tile.coords.z / (2 * Math.PI * 6378137);
            candidate = {id, label, tile, parts: [], boxes: new Map(), height: record.height,
                linkedId: record.linkedId, collide: layout.projected_collide,
                identity: layout.projected_identity, repeatGroup: layout.repeat_group, repeatDistance: layout.repeat_distance,
                sourceTileIdentity: tile, sourceZoom: tile.coords.z, anchor: [
                tile.min.x + position[0] / unitsPerMeter, tile.min.y + position[1] / unitsPerMeter]};
            candidates.set(id, candidate);
        }
        candidate.parts.push({mesh, record, data});
        if (!record.eligible) continue;
        for (const {eye, matrix, inverse} of cameras) {
            const box = getScreenBounds(mesh, data, label, tile, frame, eye.camera.position, matrix,
                eye.viewport.width, eye.viewport.height, clockwiseRotation, terrainExaggeration, terrainTransitionDuration, terrainTime, terrainSurface, terrainCache?.results, inverse, eye.id);
            if (box) candidate.boxes.set(eye.id, unionBounds(candidate.boxes.get(eye.id), box));
        }
    }
    // A label without a box on screen stays hidden and blocks no other label,
    // so do not sort and place it, unless a link needs its order.
    const linkedIds = new Set<string | undefined>();
    for (const candidate of candidates.values()) linkedIds.add(candidate.linkedId);
    const placeable = [...candidates.values()].filter(candidate => candidate.boxes.size > 0 ||
        linkedIds.has(candidate.id) || (candidate.linkedId !== undefined && candidates.has(candidate.linkedId)));
    const sorted = placeable.sort((left, right) =>
        left.label.container.label.layout.priority - right.label.container.label.layout.priority ||
        left.tile.build_id - right.tile.build_id || Number(left.id) - Number(right.id));
    const visibility = resolveLabelPlacement(sorted, {
        viewports: new Map(frame.renderViews.map(eye => [eye.id, eye.viewport])),
        isDuplicate: (candidate, previous) => areGeographicLabelCopies(candidate, previous, {
            worldWidth: 2 * Math.PI * PROJECTION_CONSTANTS.mercatorRadius,
            wrapHorizontal: frame.projection.type === 'globe'
        })
    });
    for (const candidate of candidates.values()) for (const {mesh, record, data} of candidate.parts) {
        if (writeMask(mesh, data, record, visibility.get(candidate) && record.eligible ? 1 : 0)) uploads.add(mesh);
    }
    uploads.forEach(mesh => mesh.upload());
    const pending = tiles.some(tile => tile.pending_label_meshes !== null);
    tiles.forEach(tile => tile.swapPendingLabels());
    return uploads.size > 0 || pending;
}

/** Read the labels of a mesh once, and again only if the mesh or its tile position changes. */
function getMeshRecords(mesh: LabelMesh, labels: NonNullable<LabelMesh['labels']>, source: NonNullable<LabelMesh['vertex_data']>,
    tile: LabelTile, globe: boolean): MeshRecords {
    const known = meshRecords.get(mesh);
    if (known && known.source === source && known.labels === labels && known.globe === globe &&
        known.x === tile.min.x && known.y === tile.min.y && known.zoom === tile.coords.z) return known;
    // A mesh can hold thousands of labels: make one view for all of them, not one per label.
    const data = new DataView(source.buffer, source.byteOffset, source.byteLength);
    let eligibility = eligible.get(mesh);
    if (!eligibility) eligible.set(mesh, eligibility = new Map());
    const offset = mesh.vertex_layout.offset!;
    const records: LabelRecord[] = [];
    for (const label of Object.values(labels)) {
        const {id, layout} = label.container.label;
        const first = label.ranges[0]?.[0];
        if (first !== undefined && !eligibility.has(label)) eligibility.set(label, data.getInt16(first + offset.a_shape + 6, true) !== 0);
        const height = layout.projected_height ?? (first === undefined || offset.a_position === undefined ? 0 :
            offset.a_terrain === undefined ? data.getInt16(first + offset.a_position + 4, true) : data.getFloat32(first + offset.a_position + 8, true));
        records.push({id: String(id), label, eligible: eligibility.get(label) ?? false, height, settled: false,
            ...getLabelExtent(mesh, data, label, tile, globe)});
    }
    const result = {source, labels, globe, x: tile.min.x, y: tile.min.y, zoom: tile.coords.z, data, records};
    meshRecords.set(mesh, result);
    return result;
}

/** Collect the different anchors of a label and the largest distance of a vertex from its anchor. */
function getLabelExtent(mesh: LabelMesh, data: DataView, label: MeshLabel, tile: LabelTile, globe: boolean): Pick<LabelRecord, 'anchors' | 'radius'> {
    const {stride} = mesh.vertex_layout, offset = mesh.vertex_layout.offset!;
    if (offset.a_projected_position === undefined && offset.a_terrain !== undefined) return {radius: Infinity};
    const anchors: number[] = [];
    let radius = 0;
    for (const [start, count] of label.ranges) for (let index = 0; index < count; index++) {
        const base = start + index * stride;
        const [x, y, z] = getStaticAnchor(data, base, offset, tile, globe);
        const last = anchors.length - 3;
        if (last < 0 || anchors[last] !== x || anchors[last + 1] !== y || anchors[last + 2] !== z) anchors.push(x, y, z);
        const shape = base + offset.a_shape;
        let distance = Math.hypot(data.getInt16(shape, true), data.getInt16(shape + 2, true)) / 256;
        if (offset.a_offset !== undefined) distance += Math.hypot(data.getInt16(base + offset.a_offset, true), data.getInt16(base + offset.a_offset + 2, true));
        if (offset.a_offsets !== undefined) {
            let along = 0;
            for (let stop = 0; stop < 4; stop++) along = Math.max(along, data.getUint16(base + offset.a_offsets + stop * 2, true) / 64);
            distance += along;
        }
        radius = Math.max(radius, distance);
    }
    const buffer = label.container.label.layout.buffer ?? [0, 0];
    // One pixel is the fixed padding of a box, and one more is a margin for rounding.
    return {anchors: new Float64Array(anchors), radius: radius + Math.max(0, buffer[0], buffer[1]) + 2};
}

/** Anchor of one vertex in the space of the camera, for all vertices without terrain. */
function getStaticAnchor(data: DataView, base: number, offset: Record<string, number>, tile: LabelTile, globe: boolean): [number, number, number] {
    if (offset.a_projected_position !== undefined) {
        return [data.getFloat32(base + offset.a_projected_position, true),
            data.getFloat32(base + offset.a_projected_position + 4, true),
            data.getFloat32(base + offset.a_projected_position + 8, true)];
    }
    const scale = 2 * Math.PI * PROJECTION_CONSTANTS.mercatorRadius / (4096 * 2 ** tile.coords.z);
    const anchor: [number, number, number] = [tile.min.x + data.getInt16(base + offset.a_position, true) * scale,
        tile.min.y + data.getInt16(base + offset.a_position + 2, true) * scale,
        data.getInt16(base + offset.a_position + 4, true)];
    return globe ? projectGeographicPosition(getGeographicProjectionProcedure('web-mercator').unproject(anchor), 'globe') : anchor;
}

/** False only when no vertex of the label can be on screen. Reads no vertex data and allocates nothing. */
function isNearView({anchors, radius}: LabelRecord, matrix: Matrix4, width: number, height: number): boolean {
    if (!anchors) return true;
    let left = true, right = true, above = true, below = true;
    for (let index = 0; index < anchors.length; index += 3) {
        const x = anchors[index], y = anchors[index + 1], z = anchors[index + 2];
        const w = matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
        // The layout hides a label with an anchor behind the camera.
        if (w <= 0) return false;
        const screenX = ((matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]) / w + 1) * width / 2;
        const screenY = (1 - (matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]) / w) * height / 2;
        left &&= screenX + radius < 0; right &&= screenX - radius > width;
        above &&= screenY + radius < 0; below &&= screenY - radius > height;
        if (!left && !right && !above && !below) return true;
    }
    return anchors.length === 0;
}

/** Write the show/hide flag of all vertices of a label. Returns whether the mesh changed. */
function writeMask(mesh: LabelMesh, data: DataView, record: LabelRecord, shown: number): boolean {
    const {stride} = mesh.vertex_layout, flag = mesh.vertex_layout.offset!.a_shape + 6;
    const {ranges} = record.label;
    // After the first write, the first vertex gives the state of all of them.
    if (record.settled && (ranges.length === 0 || data.getInt16(ranges[0][0] + flag, true) === shown)) return false;
    let changed = false;
    for (const [start, count] of ranges) for (let index = 0; index < count; index++) {
        const offset = start + index * stride + flag;
        if (data.getInt16(offset, true) !== shown) {
            data.setInt16(offset, shown, true);
            changed = true;
        }
    }
    record.settled = true;
    return changed;
}

/** Reconstruct the shader's rotated pixel quad from retained packed geometry, including atlas ranges. */
function getScreenBounds(mesh: LabelMesh, data: DataView, label: MeshLabel, tile: LabelTile, frame: HostFrame,
    eye: readonly number[], matrix: Matrix4, width: number, height: number,
    clockwiseRotation: boolean, terrainExaggeration: number, transitionDuration: number, terrainTime: number,
    terrainSurface?: TerrainSurfaceCollection, terrainCache?: Map<string, boolean>, inverse?: Matrix4, eyeId?: string): Bounds | null {
    if (!mesh.vertex_layout.offset) return null;
    const {stride, offset} = mesh.vertex_layout;
    let bounds: Bounds | undefined;
    /** A billboard has constant clip depth; probe its rectangle, not only its geographic anchor. */
    let clipDepth: number | undefined;
    let anchorScreen: [number, number] | undefined;
    for (const [start, count] of label.ranges) for (let index = 0; index < count; index++) {
        const base = start + index * stride;
        let anchor: [number, number, number];
        if (offset.a_projected_position !== undefined || offset.a_terrain === undefined) {
            anchor = getStaticAnchor(data, base, offset, tile, frame.projection.type === 'globe');
            if (offset.a_projected_position === undefined && frame.projection.type === 'globe' && isGlobeOccluded(anchor, eye)) return null;
        } else {
            const scale = 2 * Math.PI * PROJECTION_CONSTANTS.mercatorRadius / (4096 * 2 ** tile.coords.z);
            anchor = [tile.min.x + data.getFloat32(base + offset.a_position, true) * scale,
                tile.min.y + data.getFloat32(base + offset.a_position + 4, true) * scale,
                data.getFloat32(base + offset.a_position + 8, true)];
            if (data.getFloat32(base + offset.a_terrain + 12, true) < 0.5) return null;
            mesh.terrainVisibleAt ??= terrainTime;
            const duration = mesh.variant?.terrainTransitionDuration ?? transitionDuration;
            const blend = duration ? Math.max(0, Math.min(1, (terrainTime - mesh.terrainVisibleAt) / duration)) : 1;
            const current = data.getFloat32(base + offset.a_terrain, true);
            const previous = data.getFloat32(base + offset.a_terrain_previous, true);
            anchor[2] += (previous + (current - previous) * blend) * terrainExaggeration;
            if (frame.projection.type === 'globe') {
                anchor = projectGeographicPosition(getGeographicProjectionProcedure('web-mercator').unproject(anchor), 'globe');
                if (isGlobeOccluded(anchor, eye)) return null;
            }
        }
        const position = matrix.transform([...anchor, 1]);
        if (position[3] <= 0 || position[2] < -position[3] || position[2] > position[3]) return null;
        const depth = position[2] / position[3];
        // Curved labels may have different anchors/depths. Unknown shared depth
        // keeps them collision-eligible rather than pretending this is a quad.
        clipDepth = clipDepth === undefined ? depth : clipDepth === depth ? depth : NaN;
        anchorScreen = [(position[0] / position[3] + 1) * width / 2, (1 - position[1] / position[3]) * height / 2];
        const shape = base + offset.a_shape;
        // Retain the existing GLSL clockwise and WGSL counter-clockwise sprite conventions.
        const angle = data.getInt16(shape + 4, true) / 4096 * (clockwiseRotation ? -1 : 1);
        let point: [number, number] = [data.getInt16(shape, true) / 256, data.getInt16(shape + 2, true) / 256];
        const displacement: [number, number] = offset.a_offset === undefined ? [0, 0] :
            [data.getInt16(base + offset.a_offset, true), -data.getInt16(base + offset.a_offset + 2, true)];
        if (offset.a_offsets !== undefined && data.getUint16(base + offset.a_offsets, true) !== 0) {
            const zoom = Math.max(0, Math.min(1, frame.geographicAnchor.zoom - tile.style_z));
            const preAngle = mixCurve(Array.from({length: 4}, (_, index) =>
                data.getInt8(base + offset.a_pre_angles + index) * Math.PI / 128), zoom);
            const curveAngle = mixCurve(Array.from({length: 4}, (_, index) =>
                data.getInt16(base + offset.a_angles + index * 2, true) * Math.PI / 16384), zoom);
            point = rotate(point, preAngle * (clockwiseRotation ? -1 : 1));
            point[0] += mixCurve(Array.from({length: 4}, (_, index) => data.getUint16(base + offset.a_offsets + index * 2, true) / 64), zoom);
            point = rotate(point, curveAngle * (clockwiseRotation ? -1 : 1));
            const rotatedOffset = rotate(displacement, angle);
            point = [point[0] + rotatedOffset[0], point[1] + rotatedOffset[1]];
        } else point = rotate([point[0] + displacement[0], point[1] + displacement[1]], angle);
        const screenX = (position[0] / position[3] + 1) * width / 2 + point[0];
        const screenY = (1 - position[1] / position[3]) * height / 2 - point[1];
        bounds = unionBounds(bounds, [screenX, screenY, screenX, screenY]);
    }
    if (!bounds) return null;
    if (terrainSurface && terrainCache && inverse && anchorScreen && typeof clipDepth === 'number' && Number.isFinite(clipDepth)) {
        const depth = clipDepth;
        const probes = [[bounds[0], bounds[1]], [bounds[0], bounds[3]], [bounds[2], bounds[1]], [bounds[2], bounds[3]],
            [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2]];
        const isBlocked = (x: number, y: number): boolean => {
            const key = `${eyeId}/${width},${height}/${x},${y},${depth}`;
            const cached = terrainCache.get(key);
            if (cached !== undefined) return cached;
            const horizontal = x / width * 2 - 1, vertical = 1 - y / height * 2;
            const near = inverse.transform([horizontal, vertical, -1, 1]), target = inverse.transform([horizontal, vertical, depth, 1]);
            const start: [number, number, number] = [near[0] / near[3], near[1] / near[3], near[2] / near[3]];
            const end: [number, number, number] = [target[0] / target[3], target[1] / target[3], target[2] / target[3]];
            const inset = terrainSurface.projection === 'globe' ? 0.25 * PROJECTION_CONSTANTS.globeRadius / PROJECTION_CONSTANTS.earthRadius : 0.25;
            const hidden = [...start, ...end].every(Number.isFinite) && terrainSurface.intersectSegment(start, end, {startInset: inset, endInset: inset}) !== null;
            if (terrainCache.size >= 10000) terrainCache.clear();
            terrainCache.set(key, hidden); return hidden;
        };
        // This refinement may restore an anchor-hidden label, never hide one
        // whose original anchor test was clear (including offset billboards).
        const blocked = isBlocked(...anchorScreen) && probes.every(([x, y]) => isBlocked(x, y));
        if (blocked) return null;
    }
    const buffer = label.container.label.layout.buffer ?? [0, 0];
    bounds = [bounds[0] - buffer[0] - 1, bounds[1] - buffer[1] - 1,
        bounds[2] + buffer[0] + 1, bounds[3] + buffer[1] + 1];
    return bounds[2] < 0 || bounds[0] > width || bounds[3] < 0 || bounds[1] > height ? null : bounds;
}

/** Singular host matrices leave terrain visibility unknown rather than hiding annotations. */
function invertFrameMatrix(matrix: Matrix4): Matrix4 | undefined {
    try {return new Matrix4(matrix).invert();}
    catch {return undefined;}
}

/** Mirror the production shader's finite eye-to-anchor sphere segment and f32 tolerance. */
function isGlobeOccluded(position: readonly number[], eye: readonly number[]): boolean {
    const radius = PROJECTION_CONSTANTS.globeRadius;
    if (Math.hypot(...eye) <= radius) return false;
    const segment = position.map((value, index) => value - eye[index]);
    const squaredLength = segment.reduce((sum, value) => sum + value * value, 0);
    if (squaredLength === 0) return false;
    const amount = Math.max(0, Math.min(1, -eye.reduce((sum, value, index) => sum + value * segment[index], 0) / squaredLength));
    const closest = eye.map((value, index) => value * (1 - amount) + position[index] * amount);
    return closest.reduce((sum, value) => sum + value * value, 0) / radius ** 2 < 1 - 1e-6;
}
/** Apply the same clockwise GLSL or counterclockwise WGSL billboard convention. */
function rotate(point: readonly [number, number], angle: number): [number, number] {
    return [point[0] * Math.cos(angle) - point[1] * Math.sin(angle), point[0] * Math.sin(angle) + point[1] * Math.cos(angle)];
}
/** Preserve the shader's 0/.33/.66/.99 piecewise interpolation, including its last interval. */
function mixCurve(values: readonly number[], zoom: number): number {
    const mix = (left: number, right: number, amount: number) => left * (1 - amount) + right * amount;
    return zoom < 0.33 ? mix(values[0], values[1], 3 * zoom) : mix(values[1],
        mix(values[2], values[3], 3 * (Math.max(zoom, 0.66) - 0.66)), 3 * (Math.max(0.33, Math.min(0.66, zoom)) - 0.33));
}
