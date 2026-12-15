/**
 * DXF (AutoCAD Drawing Exchange Format) writer, in the R12 dialect.
 *
 * R12 is the one DXF every laser and CAD program reads the same way:
 * LightBurn, RDWorks, EZCAD, LaserGRBL, CorelDRAW, Rhino, AutoCAD. A file
 * in it has no handles, object tables or subclass markers to get wrong, and
 * its outline entity is POLYLINE / VERTEX / SEQEND.
 *
 * (This writer used to put LWPOLYLINE, a later entity, under an R12 header
 * and with none of the markers that entity needs. Forgiving programs drew
 * it; strict ones refused the file or opened it empty.)
 *
 * What a file holds: closed outlines in millimetres on two layers, so each
 * operation can be given its own power and speed in the laser software —
 * ENGRAVE (blue) for the artwork, to be filled, and CUT (red) for the
 * pendant's edge and holes. They are written in the order they should run:
 * see `buildLaserExportAssets` in lib/laser-export.ts, which also turns the
 * pendant's 100 x 116 viewBox into millimetres before this is called.
 *
 * Plain text against a fixed spec, so no DXF library is pulled in for it.
 */

import type { Polyline } from './svg-path-flatten';

export type DxfLayer = 'CUT' | 'ENGRAVE';

/**
 * AutoCAD colour index of each layer: 5 is blue, 1 is red. The colours this
 * file has always had: a workshop's laser settings may be tied to them.
 */
const LAYER_COLOUR: Record<DxfLayer, number> = { ENGRAVE: 5, CUT: 1 };

// CRLF: the laser programs are Windows programs, and some of the older ones
// read a file with bare line feeds as one long line.
function line(code: number, value: string | number): string {
  return `${code}\r\n${value}\r\n`;
}

/** A tenth of a micron: far finer than a laser can place a spot, and no float noise (1.0000000000002) or exponents in the file. */
function mm(n: number): string {
  return n.toFixed(4);
}

function point(x: number, y: number): string {
  return line(10, mm(x)) + line(20, mm(y)) + line(30, mm(0));
}

function header(minX: number, minY: number, maxX: number, maxY: number): string {
  return (
    line(0, 'SECTION') +
    line(2, 'HEADER') +
    line(9, '$ACADVER') +
    line(1, 'AC1009') + // R12
    line(9, '$INSBASE') +
    point(0, 0) +
    line(9, '$EXTMIN') +
    point(minX, minY) +
    line(9, '$EXTMAX') +
    point(maxX, maxY) +
    // Millimetres. These two came after R12, but a program that knows them
    // sizes the drawing without asking, and one that does not skips them.
    line(9, '$INSUNITS') +
    line(70, 4) +
    line(9, '$MEASUREMENT') +
    line(70, 1) +
    line(0, 'ENDSEC')
  );
}

function tables(): string {
  // The layers name the CONTINUOUS linetype, so it has to be defined: a
  // strict reader stops at a layer whose linetype is not in the file.
  const layer = (name: string, colour: number) =>
    line(0, 'LAYER') + line(2, name) + line(70, 0) + line(62, colour) + line(6, 'CONTINUOUS');

  return (
    line(0, 'SECTION') +
    line(2, 'TABLES') +
    line(0, 'TABLE') +
    line(2, 'LTYPE') +
    line(70, 1) +
    line(0, 'LTYPE') +
    line(2, 'CONTINUOUS') +
    line(70, 0) +
    line(3, 'Solid line') +
    line(72, 65) +
    line(73, 0) +
    line(40, mm(0)) +
    line(0, 'ENDTAB') +
    line(0, 'TABLE') +
    line(2, 'LAYER') +
    line(70, 3) +
    layer('0', 7) +
    layer('ENGRAVE', LAYER_COLOUR.ENGRAVE) +
    layer('CUT', LAYER_COLOUR.CUT) +
    line(0, 'ENDTAB') +
    line(0, 'ENDSEC')
  );
}

export interface DxfPolylineSpec {
  points: Polyline;
  layer: DxfLayer;
  closed: boolean;
}

function polyline({ points, layer, closed }: DxfPolylineSpec): string {
  if (points.length < 2) return '';
  // The colour goes on the entity as well as the layer: some laser programs
  // sort outlines by the colour each one carries and never read the layers.
  const colour = LAYER_COLOUR[layer];
  let entity =
    line(0, 'POLYLINE') +
    line(8, layer) +
    line(62, colour) +
    line(66, 1) + // vertices follow
    point(0, 0) +
    line(70, closed ? 1 : 0);
  for (const p of points) {
    entity += line(0, 'VERTEX') + line(8, layer) + point(p.x, p.y);
  }
  return entity + line(0, 'SEQEND') + line(8, layer);
}

/**
 * A complete DXF of `polylines`, in the order given. Every point is in
 * millimetres, Y up. A closed outline must not repeat its first point at the
 * end: the closed flag joins it, and a repeat is a zero-length move.
 */
export function buildDxf(polylines: DxfPolylineSpec[]): string {
  // Plain loops, not `Math.min(...xs)`: an engraving has tens of thousands
  // of points, and that many call arguments overflow the stack.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { points } of polylines) {
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (minX > maxX) minX = minY = maxX = maxY = 0;

  // Joined once at the end: adding to one string per vertex is slow at this size.
  const entities = polylines.map(polyline).join('');
  return (
    header(minX, minY, maxX, maxY) +
    tables() +
    line(0, 'SECTION') +
    line(2, 'BLOCKS') +
    line(0, 'ENDSEC') +
    line(0, 'SECTION') +
    line(2, 'ENTITIES') +
    entities +
    line(0, 'ENDSEC') +
    line(0, 'EOF')
  );
}
