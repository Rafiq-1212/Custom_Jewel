/**
 * The one check of the laser DXF: `npm run check:dxf`. It fails if the file
 * stops being a whole R2000 file with thin outlines, or if a curve is no
 * longer flattened to the tolerance asked for.
 */
import assert from 'node:assert/strict';
import { buildDxf } from '../lib/dxf-writer';
import { etchLines } from '../lib/etch-lines';
import { orderForTravel, windByNesting } from '../lib/laser-outlines';
import { signedArea } from '../lib/pendant-geometry';
import { flattenPath, simplifyPolyline } from '../lib/svg-path-flatten';

// A circle of radius 45 flattened to 0.01: every flat stays that close to it, and it takes more than the fixed 64.
const [circle] = flattenPath('M5 50 A45 45 0 1 0 95 50 A45 45 0 1 0 5 50 Z', 0.01);
for (let i = 0; i + 1 < circle.length; i++) {
  const sag = 45 - Math.hypot((circle[i].x + circle[i + 1].x) / 2 - 50, (circle[i].y + circle[i + 1].y) / 2 - 50);
  assert.ok(sag <= 0.01 + 1e-9, `a flat sits ${sag} inside the circle`);
}
assert.ok(circle.length > 64);
// Without a tolerance the previews' fixed count is untouched: 1 + 32 + 32 + the closing point.
assert.equal(flattenPath('M5 50 A45 45 0 1 0 95 50 A45 45 0 1 0 5 50 Z')[0].length, 66);
// A gentle curve gets few pieces, a straight "curve" one.
assert.equal(flattenPath('M0 0 C1 0 2 0 3 0', 0.01)[0].length, 2);

// Simplifying drops a repeated point and the middle of a straight run, and keeps a corner and both ends.
const square = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }];
assert.deepEqual(simplifyPolyline(square, 0.001), [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 0, y: 0 }]);

// A ring with an island in its hole, all handed over clockwise: outer and island come back anticlockwise, the hole clockwise.
const box = (min: number, max: number) => [{ x: min, y: min }, { x: min, y: max }, { x: max, y: max }, { x: max, y: min }];
assert.deepEqual(windByNesting([box(4, 6), box(0, 10), box(2, 8)]).map((o) => Math.sign(signedArea(o))), [1, 1, -1]);
// Travel: from the origin the near line comes first, and the far one is started from the end nearer to where that stopped.
const open = (...xs: number[]) => ({ points: xs.map((x) => ({ x, y: 0 })), closed: false });
assert.deepEqual(orderForTravel([open(30, 20), open(1, 2)]), [open(1, 2), open(20, 30)]);

// Etching, on a small picture: `on` says which pixels are ink.
const SIDE = 160;
const etch = (on: (x: number, y: number) => boolean) =>
  etchLines(
    Uint8Array.from({ length: SIDE * SIDE }, (_, i) => (on(i % SIDE, Math.floor(i / SIDE)) ? 1 : 0)),
    SIDE,
    SIDE,
    { spot: 4, spacing: 6, minLength: 6, tolerance: 0.2 },
  );
const inside = (v: number) => v > 20 && v < 140;
const lengthOf = (points: Array<{ x: number; y: number }>) =>
  points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - points[i].x, p.y - points[i].y), 0);
// A pen stroke is one line down its middle, not two down its sides: upright, and at a slant (which once lost whole stretches).
for (const slant of [0, 0.4, 1]) {
  const stroke = etch((x, y) => inside(y) && Math.abs(x - 10 - y * slant) <= 2);
  assert.equal(stroke.length, 1, `slant ${slant}`);
  assert.ok(lengthOf(stroke[0].points) > 110 * Math.hypot(1, slant), `slant ${slant}`);
  assert.ok(stroke[0].points.every((p) => Math.abs(p.x - 10.5 - (p.y - 0.5) * slant) < 1.5), `slant ${slant}`);
}
// Two strokes that cross are two lines, straight through. A ring is one closed line.
assert.equal(etch((x, y) => (inside(x) && Math.abs(y - 80) <= 1) || (inside(y) && Math.abs(x - 80) <= 1)).length, 2);
const ring = etch((x, y) => Math.abs(Math.hypot(x - 80, y - 80) - 50) <= 1.5);
assert.deepEqual(ring.map((l) => l.closed), [true]);
// Ink wider than a stroke keeps its shape: rings, the outer one half a spot (2) inside the edge, and none outside it.
const dot = etch((x, y) => Math.hypot(x - 80, y - 80) < 9);
assert.ok(dot.length >= 2 && dot.every((l) => l.closed));
assert.ok(dot[0].points.every((p) => Math.abs(Math.hypot(p.x - 80.5, p.y - 80.5) - 7) < 1));
// A solid patch is burnt all over and only inside: every point of it within half a spot of a line, every line half a spot in.
const fill = etch((x, y) => inside(x) && inside(y));
const dots = fill.map(({ points }) => [...points, points[0]].slice(1).flatMap((p, i) => {
  const q = points[i];
  const n = Math.ceil(Math.hypot(p.x - q.x, p.y - q.y));
  return Array.from({ length: n + 1 }, (_, k) => ({ x: q.x + ((p.x - q.x) * k) / n, y: q.y + ((p.y - q.y) * k) / n }));
})).flat();
assert.ok(fill.every((l) => l.closed) && dots.every((p) => p.x > 22.5 && p.x < 138.5 && p.y > 22.5 && p.y < 138.5));
const gapTo = (p: { x: number; y: number }) => Math.min(...dots.map((q) => Math.hypot(p.x - q.x, p.y - q.y)));
// (Bar the very corners, which a round spot cannot reach without burning past the edge.)
const nearEdge = (v: number) => v < 26 || v > 135;
for (let y = 21.5; y < 140; y += 3) {
  for (let x = 21.5; x < 140; x += 3) if (!(nearEdge(x) && nearEdge(y))) assert.ok(gapTo({ x, y }) <= 2.5, `bare at ${x},${y}`);
}
assert.deepEqual(etch(() => false), []);

const dxf = buildDxf([
  { layer: 'ENGRAVE', closed: false, points: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2.00000004 }] },
  { layer: 'CUT', closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }] },
]);
const lines = dxf.split('\r\n');
assert.ok(!dxf.replace(/\r\n/g, '').includes('\n'), 'every line ends CRLF');
assert.equal(lines.length % 2, 1, 'group code and value come in pairs');
const pairs: Array<[string, string]> = [];
for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([lines[i], lines[i + 1]]);
const entities = pairs.filter(([code]) => code === '0').map(([, value]) => value);
// R2000, the oldest DXF with a line weight: one LWPOLYLINE per outline, each with its own handle and the thin pen.
assert.ok(dxf.includes('$ACADVER\r\n1\r\nAC1015'));
assert.equal(entities.filter((e) => e === 'LWPOLYLINE').length, 2);
assert.ok(!entities.includes('POLYLINE'));
assert.equal(pairs.filter(([code, value]) => code === '100' && value === 'AcDbPolyline').length, 2);
assert.equal(dxf.split('AcDbEntity\r\n8\r\nENGRAVE\r\n62\r\n5\r\n370\r\n5\r\n').length, 2);
assert.equal(entities.at(-1), 'EOF');
// No handle is used twice, and the next free one is past them all.
const [seed, ...handles] = pairs.filter(([code]) => code === '5' || code === '105').map(([, value]) => parseInt(value, 16));
assert.equal(new Set(handles).size, handles.length);
assert.ok(seed > Math.max(...handles));
// Millimetres are declared.
assert.ok(dxf.includes('$INSUNITS\r\n70\r\n4'));
// Engraving is written before the cut, in the order handed over.
assert.ok(dxf.indexOf('AcDbEntity\r\n8\r\nENGRAVE') < dxf.indexOf('AcDbEntity\r\n8\r\nCUT'));
// Numbers are plain decimals, and the extents are the drawing's own.
const drawn = pairs.slice(pairs.findIndex(([code, value]) => code === '2' && value === 'ENTITIES'), pairs.findIndex(([code, value]) => code === '2' && value === 'OBJECTS'));
assert.ok(drawn.filter(([code]) => code === '10' || code === '20').every(([, value]) => /^-?\d+\.\d{4}$/.test(value)));
assert.ok(dxf.includes('$EXTMAX\r\n10\r\n10.0000\r\n20\r\n10.0000'));

console.log('dxf export: ok');
