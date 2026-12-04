// OSM way -> native 3DStreet Managed Street scene entities.
//
// Pure module (no AFRAME/THREE/DOM). It reuses the upstream OSM street logic
// verbatim (cross-section from tags, stretch simplification, local projection)
// and emits the same entity shape the editor's own "upgrade OSM street" flow
// creates: a `shape` centerline path plus a `managed-street` following it via
// `path`. The result is a scene document fragment the embed bridge loads with
// `init {scene}`, so no engine API is invented and the street stays editable.
//
// Scene axes follow upstream `latLonToLocal`: x = north, z = east, in metres.
import { crossSectionFromTags } from '../../src/tested/osm-way-tags.js';
import {
  latLonToLocal,
  stretchForWindow,
  encodeStretchPoints
} from '../../src/tested/osm-street-import.js';

const STREET_Y = 0.05;
const PATH_LINE_COLOR = '#9da7b4';
const PATH_LINE_WIDTH = 0.1;
const MIN_LENGTH_M = 8;
export const MAX_CONTROL_POINTS = 64;

/** Entity ids must be CSS-selector safe: managed-street.path is `#id`. */
export const pathIdForWay = (wayId) => `osm-path-${String(wayId).replace(/[^A-Za-z0-9_-]/g, '_')}`;

const fix = (n, d = 2) => Number(n.toFixed(d));

/**
 * @param {{id: string|number, tags: Object, nodes: Array<{lat:number, lon:number}>}} way
 * @param {{lat:number, lon:number}} origin geographic origin of the scene.
 * @param {{maxDeviationM?: number, minLengthM?: number}} [opts]
 * @returns {{ok: true, entities: Array, facts: Object, street: Object, lengthM: number, points: Array}
 *   | {ok: false, reason: string}} A failure never throws: the caller keeps the
 *   original OSM geometry for that way.
 */
export function streetEntitiesForWay(way, origin, opts = {}) {
  const { maxDeviationM = 1.5, minLengthM = MIN_LENGTH_M } = opts;
  if (!way || !way.tags || !way.tags.highway) return { ok: false, reason: 'not-a-highway' };
  if (!Array.isArray(way.nodes) || way.nodes.length < 2) return { ok: false, reason: 'no-geometry' };
  if (!Number.isFinite(origin?.lat) || !Number.isFinite(origin?.lon)) return { ok: false, reason: 'no-origin' };

  const line = way.nodes.map((n) => latLonToLocal(origin, n));
  // The registry's corridor holds at most MAX_CONTROL_POINTS points: loosen the simplification instead of cutting the way short.
  let stretch = null;
  for (let tol = maxDeviationM, i = 0; i < 5; i++, tol *= 2) {
    stretch = stretchForWindow([line], null, { windowM: Infinity, maxDeviationM: tol, minLengthM });
    if (!stretch || stretch.points.length <= MAX_CONTROL_POINTS) break;
  }
  if (!stretch) return { ok: false, reason: 'too-short' };
  if (stretch.points.length > MAX_CONTROL_POINTS) return { ok: false, reason: 'too-many-control-points' };

  const { segments, facts } = crossSectionFromTags(way.tags, {});
  if (!segments || segments.length === 0) return { ok: false, reason: 'no-cross-section' };
  const width = fix(segments.reduce((sum, s) => sum + s.width, 0), 3);
  const street = {
    name: facts.name || `OSM ${facts.class || 'street'}`,
    width,
    length: stretch.lengthM,
    segments
  };

  const pts = stretch.points;
  const c = { x: 0, z: 0 };
  for (const p of pts) {
    c.x += p.x;
    c.z += p.z;
  }
  c.x /= pts.length;
  c.z /= pts.length;

  const osmStamp = {
    'data-osm-way-id': String(way.id),
    'data-osm-stretch': encodeStretchPoints(pts),
    'data-osm-class': facts.class || 'street',
    'data-osm-source': 'pinnow-city'
  };
  const pathId = pathIdForWay(way.id);
  const position = `${fix(c.x)} ${STREET_Y} ${fix(c.z)}`;

  const shape = {
    id: pathId,
    'data-layer-name': `Path • ${street.name}`,
    components: {
      shape: `lineColor: ${PATH_LINE_COLOR}; lineWidth: ${PATH_LINE_WIDTH}; curveType: smooth`,
      position
    },
    children: pts.map((p) => ({
      class: 'hideFromSceneGraph',
      components: {
        'shape-vertex': '',
        position: `${fix(p.x - c.x)} 0 ${fix(p.z - c.z)}`
      }
    }))
  };
  if (pts.length === 2) delete shape.children; // handled below: a straight piece needs no path

  const managed = {
    sourceType: 'json-blob',
    sourceValue: JSON.stringify(street),
    showVehicles: true,
    showStriping: true,
    synchronize: true,
    playable: true,
    importSource: 'pinnow-city'
  };

  let entities;
  if (pts.length === 2) {
    const [a, b] = pts;
    const bearing = (Math.atan2(b.x - a.x, b.z - a.z) * 180) / Math.PI;
    entities = [
      {
        'data-layer-name': `Managed Street • ${street.name}`,
        components: {
          position,
          rotation: `0 ${fix(bearing)} 0`,
          'managed-street': managed,
          // Saved scenes without an explicit street-align are migrated to length:start (legacy); the chord midpoint is the origin here.
          'street-align': 'width: center; length: middle'
        },
        ...osmStamp
      }
    ];
  } else {
    entities = [
      shape,
      {
        'data-layer-name': `Managed Street • ${street.name}`,
        components: {
          position,
          'managed-street': { ...managed, path: `#${pathId}` },
          'street-align': 'width: center; length: middle'
        },
        ...osmStamp
      }
    ];
  }
  return { ok: true, entities, facts, street, lengthM: stretch.lengthM, points: pts };
}

/** A scene document the embed bridge accepts in `init {scene}`. */
export function sceneDocument(entities, title = 'PINNOW OSM streets') {
  return {
    title,
    version: '0.5.6',
    data: [
      {
        id: 'street-container',
        'data-layer-name': 'User Layers',
        components: { 'set-loader-from-hash': '' },
        children: entities
      }
    ]
  };
}

/** Minimal OSM XML reader: ways with tags and resolved node coordinates. */
export function parseOsmWays(xml) {
  const nodes = new Map();
  for (const m of xml.matchAll(/<node\b([^>]*?)\/?>/g)) {
    const a = m[1];
    const id = /\bid="(\d+)"/.exec(a)?.[1];
    const lat = /\blat="([-\d.]+)"/.exec(a)?.[1];
    const lon = /\blon="([-\d.]+)"/.exec(a)?.[1];
    if (id && lat && lon) nodes.set(id, { lat: Number(lat), lon: Number(lon) });
  }
  const unescape = (s) =>
    s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const ways = [];
  for (const m of xml.matchAll(/<way\b([^>]*)>([\s\S]*?)<\/way>/g)) {
    const id = /\bid="(\d+)"/.exec(m[1])?.[1];
    if (!id) continue;
    const refs = [...m[2].matchAll(/<nd ref="(\d+)"/g)].map((r) => nodes.get(r[1])).filter(Boolean);
    const tags = {};
    for (const t of m[2].matchAll(/<tag k="([^"]*)" v="([^"]*)"/g)) tags[unescape(t[1])] = unescape(t[2]);
    ways.push({ id, tags, nodes: refs });
  }
  return ways;
}
