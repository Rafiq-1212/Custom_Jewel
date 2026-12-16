/**
 * DXF (AutoCAD Drawing Exchange Format) writer, in the R2000 dialect.
 *
 * R2000 (AC1015) because it is the oldest DXF that carries a line weight.
 * Without one a drawing program picks its own pen: Affinity drew every
 * outline of an R12 file about a third of a millimetre thick, which on a
 * 25 mm pendant turned the engraving into blobs. Every laser and CAD program
 * in use reads R2000: LightBurn, RDWorks, EZCAD, CorelDRAW, Rhino, AutoCAD.
 *
 * Unlike R12, R2000 needs its whole skeleton to be there: handles, the
 * standard tables, the two layout blocks and the object dictionaries. That
 * skeleton never changes, so it is the fixed text below; only the extents,
 * the outlines and the next free handle are filled in. (An earlier version
 * put LWPOLYLINE under an R12 header with none of this. Strict programs
 * refused the file.)
 *
 * What a file holds, in millimetres, on two layers, so each operation can be
 * given its own power and speed in the laser software: ENGRAVE (blue), the
 * artwork as single lines to be followed once and not filled, and CUT (red),
 * the closed outlines of the pendant's edge and holes. They are written in
 * the order they should run: see `buildLaserExportAssets` in
 * lib/laser-export.ts, which also turns the pendant's 100 x 116 viewBox into
 * millimetres before this is called.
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

/**
 * Pen width of every outline, in hundredths of a millimetre: 0.05 mm, the
 * thinnest a DXF can name. (0 is not thinner: it means "the program's
 * default", which is the thick pen this is here to avoid.) It only changes
 * how a drawing program shows the file; a laser follows the outline itself.
 */
const LINE_WEIGHT = 5;

/** Handle of the model space block record, which owns every outline. */
const MODEL_SPACE = '17';
/** Outlines take handles from here up; the skeleton's own are all below it. */
const FIRST_ENTITY_HANDLE = 0x100;

/** A tenth of a micron: far finer than a laser can place a spot, and no float noise (1.0000000000002) or exponents in the file. */
function mm(n: number): string {
  return n.toFixed(4);
}

/**
 * "code value" lines to DXF text. CRLF: the laser programs are Windows
 * programs, and some of the older ones read bare line feeds as one long line.
 */
function dxf(text: string): string {
  let out = '';
  for (const row of text.trim().split('\n')) {
    const at = row.indexOf(' ');
    out += at < 0 ? `${row}\r\n\r\n` : `${row.slice(0, at)}\r\n${row.slice(at + 1)}\r\n`;
  }
  return out;
}

const layerRecord = (handle: string, name: string, colour: number) => `
0 LAYER
5 ${handle}
330 1
100 AcDbSymbolTableRecord
100 AcDbLayerTableRecord
2 ${name}
70 0
62 ${colour}
6 Continuous
370 ${LINE_WEIGHT}
390 13`;

const linetype = (handle: string, name: string) => `
0 LTYPE
5 ${handle}
330 2
100 AcDbSymbolTableRecord
100 AcDbLinetypeTableRecord
2 ${name}
70 0
3
72 65
73 0
40 0.0`;

const emptyTable = (name: string, handle: string) => `
0 TABLE
2 ${name}
5 ${handle}
330 0
100 AcDbSymbolTable
70 0
0 ENDTAB`;

const block = (name: string, record: string, begin: string, end: string) => `
0 BLOCK
5 ${begin}
330 ${record}
100 AcDbEntity
8 0
100 AcDbBlockBegin
2 ${name}
70 0
10 0.0
20 0.0
30 0.0
3 ${name}
1
0 ENDBLK
5 ${end}
330 ${record}
100 AcDbEntity
8 0
100 AcDbBlockEnd`;

/** A layout object: one for model space, one for the (unused) paper sheet. */
const layout = (handle: string, name: string, order: number, record: string) => `
0 LAYOUT
5 ${handle}
330 D
100 AcDbPlotSettings
1
4 A3
6
40 7.5
41 20.0
42 7.5
43 20.0
44 420.0
45 297.0
46 0.0
47 0.0
48 0.0
49 0.0
140 0.0
141 0.0
142 1.0
143 1.0
70 ${order === 0 ? 1024 : 0}
72 1
73 0
74 5
7
75 16
76 0
77 2
78 300
147 1.0
148 0.0
149 0.0
100 AcDbLayout
1 ${name}
70 1
71 ${order}
10 0.0
20 0.0
11 420.0
21 297.0
12 0.0
22 0.0
32 0.0
14 1e+20
24 1e+20
34 1e+20
15 -1e+20
25 -1e+20
35 -1e+20
146 0.0
13 0.0
23 0.0
33 0.0
16 1.0
26 0.0
36 0.0
17 0.0
27 1.0
37 0.0
76 1
330 ${record}`;

interface Extents {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Everything before the outlines. `handseed` is the next handle not in use. */
function head({ minX, minY, maxX, maxY }: Extents, handseed: string): string {
  // The opening view, so the pendant fills the window instead of being a
  // speck near the origin of a much larger default view.
  const height = Math.max(maxY - minY, maxX - minX, 1) * 1.1;
  return dxf(`
0 SECTION
2 HEADER
9 $ACADVER
1 AC1015
9 $INSBASE
10 0.0
20 0.0
30 0.0
9 $EXTMIN
10 ${mm(minX)}
20 ${mm(minY)}
30 0.0
9 $EXTMAX
10 ${mm(maxX)}
20 ${mm(maxY)}
30 0.0
9 $HANDSEED
5 ${handseed}
9 $MEASUREMENT
70 1
9 $INSUNITS
70 4
0 ENDSEC
0 SECTION
2 CLASSES
0 ENDSEC
0 SECTION
2 TABLES
0 TABLE
2 VPORT
5 8
330 0
100 AcDbSymbolTable
70 1
0 VPORT
5 23
330 8
100 AcDbSymbolTableRecord
100 AcDbViewportTableRecord
2 *Active
70 0
10 0.0
20 0.0
11 1.0
21 1.0
12 ${mm((minX + maxX) / 2)}
22 ${mm((minY + maxY) / 2)}
13 0.0
23 0.0
14 0.5
24 0.5
15 0.5
25 0.5
16 0.0
26 0.0
36 1.0
17 0.0
27 0.0
37 0.0
40 ${mm(height)}
41 1.34
42 50.0
43 0.0
44 0.0
50 0.0
51 0.0
71 0
72 1000
73 1
74 3
75 0
76 0
77 0
78 0
0 ENDTAB
0 TABLE
2 LTYPE
5 2
330 0
100 AcDbSymbolTable
70 3${linetype('24', 'ByBlock')}${linetype('25', 'ByLayer')}${linetype('26', 'Continuous')}
0 ENDTAB
0 TABLE
2 LAYER
5 1
330 0
100 AcDbSymbolTable
70 3${layerRecord('27', '0', 7)}${layerRecord('2C', 'ENGRAVE', LAYER_COLOUR.ENGRAVE)}${layerRecord('2D', 'CUT', LAYER_COLOUR.CUT)}
0 ENDTAB
0 TABLE
2 STYLE
5 5
330 0
100 AcDbSymbolTable
70 1
0 STYLE
5 29
330 5
100 AcDbSymbolTableRecord
100 AcDbTextStyleTableRecord
2 Standard
70 0
40 0.0
41 1.0
50 0.0
71 0
42 2.5
3 txt
4
0 ENDTAB${emptyTable('VIEW', '7')}${emptyTable('UCS', '6')}
0 TABLE
2 APPID
5 3
330 0
100 AcDbSymbolTable
70 1
0 APPID
5 2A
330 3
100 AcDbSymbolTableRecord
100 AcDbRegAppTableRecord
2 ACAD
70 0
0 ENDTAB
0 TABLE
2 DIMSTYLE
5 4
330 0
100 AcDbSymbolTable
70 1
100 AcDbDimStyleTable
0 DIMSTYLE
105 2B
330 4
100 AcDbSymbolTableRecord
100 AcDbDimStyleTableRecord
2 Standard
70 0
0 ENDTAB
0 TABLE
2 BLOCK_RECORD
5 9
330 0
100 AcDbSymbolTable
70 2
0 BLOCK_RECORD
5 ${MODEL_SPACE}
330 9
100 AcDbSymbolTableRecord
100 AcDbBlockTableRecord
2 *Model_Space
340 1A
0 BLOCK_RECORD
5 1B
330 9
100 AcDbSymbolTableRecord
100 AcDbBlockTableRecord
2 *Paper_Space
340 1E
0 ENDTAB
0 ENDSEC
0 SECTION
2 BLOCKS${block('*Model_Space', MODEL_SPACE, '18', '19')}${block('*Paper_Space', '1B', '1C', '1D')}
0 ENDSEC
0 SECTION
2 ENTITIES`);
}

/** Everything after the outlines: the dictionaries a R2000 reader looks up. */
const TAIL = dxf(`
0 ENDSEC
0 SECTION
2 OBJECTS
0 DICTIONARY
5 A
330 0
100 AcDbDictionary
281 1
3 ACAD_GROUP
350 C
3 ACAD_LAYOUT
350 D
0 DICTIONARY
5 C
330 A
100 AcDbDictionary
281 1
0 DICTIONARY
5 D
330 A
100 AcDbDictionary
281 1
3 Model
350 1A
3 Layout1
350 1E${layout('1A', 'Model', 0, MODEL_SPACE)}${layout('1E', 'Layout1', 1, '1B')}
0 ENDSEC
0 EOF`);

export interface DxfPolylineSpec {
  points: Polyline;
  layer: DxfLayer;
  closed: boolean;
}

function polyline({ points, layer, closed }: DxfPolylineSpec, handle: number): string {
  // The colour and the line weight go on the entity as well as the layer:
  // some programs sort outlines by what each one carries and never read the
  // layer table.
  let entity =
    `0\r\nLWPOLYLINE\r\n5\r\n${handle.toString(16).toUpperCase()}\r\n330\r\n${MODEL_SPACE}\r\n` +
    `100\r\nAcDbEntity\r\n8\r\n${layer}\r\n62\r\n${LAYER_COLOUR[layer]}\r\n370\r\n${LINE_WEIGHT}\r\n` +
    `100\r\nAcDbPolyline\r\n90\r\n${points.length}\r\n70\r\n${closed ? 1 : 0}\r\n`;
  for (const p of points) entity += `10\r\n${mm(p.x)}\r\n20\r\n${mm(p.y)}\r\n`;
  return entity;
}

/**
 * A complete DXF of `polylines`, in the order given. Every point is in
 * millimetres, Y up. A closed outline must not repeat its first point at the
 * end: the closed flag joins it, and a repeat is a zero-length move.
 */
export function buildDxf(polylines: DxfPolylineSpec[]): string {
  const drawn = polylines.filter((p) => p.points.length >= 2);
  // Plain loops, not `Math.min(...xs)`: an engraving has tens of thousands
  // of points, and that many call arguments overflow the stack.
  const extents: Extents = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const { points } of drawn) {
    for (const p of points) {
      if (p.x < extents.minX) extents.minX = p.x;
      if (p.y < extents.minY) extents.minY = p.y;
      if (p.x > extents.maxX) extents.maxX = p.x;
      if (p.y > extents.maxY) extents.maxY = p.y;
    }
  }
  if (extents.minX > extents.maxX) extents.minX = extents.minY = extents.maxX = extents.maxY = 0;

  const handseed = (FIRST_ENTITY_HANDLE + drawn.length).toString(16).toUpperCase();
  // Joined once at the end: adding to one string per outline is slow at this size.
  return head(extents, handseed) + drawn.map((p, i) => polyline(p, FIRST_ENTITY_HANDLE + i)).join('') + TAIL;
}
