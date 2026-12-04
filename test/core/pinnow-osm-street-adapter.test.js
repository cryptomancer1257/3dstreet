/* global describe, it */

/**
 * PINNOW OSM way -> Managed Street scene entities: the adapter reuses the
 * upstream tag/stretch logic and must never throw (a failed way keeps its
 * original OSM geometry).
 */

import assert from 'assert';
import {
  parseOsmWays,
  pathIdForWay,
  sceneDocument,
  streetEntitiesForWay
} from '../../pinnow/city/osm-street-adapter.js';
import { latLonToLocal } from '../../src/tested/osm-street-import.js';

const ORIGIN = { lat: 10.777, lon: 106.7009 };
// ~north-south, 111 m per 0.001 deg lat.
const line = (pts) => pts.map(([lat, lon]) => ({ lat, lon }));
const STRAIGHT = line([
  [10.777, 106.7009],
  [10.778, 106.7009]
]);
const BENT = line([
  [10.777, 106.7009],
  [10.7775, 106.7009],
  [10.7775, 106.7019],
  [10.778, 106.7019]
]);

describe('pinnow osm street adapter', () => {
  it('turns a straight secondary way into one managed street with real lanes', () => {
    const r = streetEntitiesForWay(
      { id: 7, tags: { highway: 'secondary', lanes: '3', oneway: 'yes', name: 'Nam Kỳ Khởi Nghĩa' }, nodes: STRAIGHT },
      ORIGIN
    );
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.entities.length, 1);
    const e = r.entities[0];
    assert.strictEqual(e.components['street-align'], 'width: center; length: middle');
    assert.strictEqual(e.components['managed-street'].sourceType, 'json-blob');
    const street = JSON.parse(e.components['managed-street'].sourceValue);
    assert.strictEqual(street.name, 'Nam Kỳ Khởi Nghĩa');
    assert.strictEqual(street.segments.filter((s) => s.type === 'drive-lane').length, 3);
    assert.ok(Math.abs(street.length - 111.2) < 1, `length ${street.length}`);
    assert.strictEqual(r.facts.lanes.source, 'osm');
  });

  it('builds a shape path and a path-following street for a bent way', () => {
    const r = streetEntitiesForWay({ id: 'w 9', tags: { highway: 'residential' }, nodes: BENT }, ORIGIN);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.entities.length, 2);
    const [shape, street] = r.entities;
    assert.strictEqual(shape.id, pathIdForWay('w 9'));
    assert.ok(/^[A-Za-z0-9_-]+$/.test(shape.id), 'path id must be selector safe');
    assert.strictEqual(shape.children.length, r.points.length);
    assert.strictEqual(street.components['managed-street'].path, `#${shape.id}`);
  });

  it('keeps shape vertices relative to the entity so the world position round-trips', () => {
    const r = streetEntitiesForWay({ id: 1, tags: { highway: 'residential' }, nodes: BENT }, ORIGIN);
    const [shape] = r.entities;
    const [cx, , cz] = shape.components.position.split(' ').map(Number);
    r.points.forEach((p, i) => {
      const [vx, , vz] = shape.children[i].components.position.split(' ').map(Number);
      assert.ok(Math.abs(cx + vx - p.x) < 0.02 && Math.abs(cz + vz - p.z) < 0.02);
    });
    const first = latLonToLocal(ORIGIN, BENT[0]);
    assert.ok(Math.abs(r.points[0].x - first.x) < 0.01 && Math.abs(r.points[0].z - first.z) < 0.01);
  });

  it('fails soft with a reason instead of throwing', () => {
    assert.deepStrictEqual(streetEntitiesForWay({ id: 1, tags: { building: 'yes' }, nodes: STRAIGHT }, ORIGIN), { ok: false, reason: 'not-a-highway' });
    assert.strictEqual(streetEntitiesForWay({ id: 1, tags: { highway: 'service' }, nodes: STRAIGHT.slice(0, 1) }, ORIGIN).reason, 'no-geometry');
    assert.strictEqual(streetEntitiesForWay({ id: 1, tags: { highway: 'service' }, nodes: STRAIGHT }, null).reason, 'no-origin');
    const stub = line([[10.777, 106.7009], [10.77705, 106.7009]]);
    assert.strictEqual(streetEntitiesForWay({ id: 1, tags: { highway: 'service' }, nodes: stub }, ORIGIN).reason, 'too-short');
    assert.strictEqual(streetEntitiesForWay(null, ORIGIN).ok, false);
  });

  it('wraps entities in a scene document the embed accepts', () => {
    const doc = sceneDocument([{ id: 'a' }], 't');
    assert.strictEqual(doc.version, '0.5.6');
    assert.strictEqual(doc.data[0].id, 'street-container');
    assert.deepStrictEqual(doc.data[0].children, [{ id: 'a' }]);
  });

  it('parses ways, tags (with XML escapes) and node coordinates', () => {
    const xml = `<osm><node id="1" lat="10.1" lon="106.1"/><node id="2" lat="10.2" lon="106.2"></node>
      <way id="5"><nd ref="1"/><nd ref="2"/><nd ref="999"/><tag k="highway" v="tertiary"/><tag k="name" v="A &amp; B"/></way></osm>`;
    const ways = parseOsmWays(xml);
    assert.strictEqual(ways.length, 1);
    assert.strictEqual(ways[0].nodes.length, 2);
    assert.strictEqual(ways[0].tags.name, 'A & B');
  });
});
