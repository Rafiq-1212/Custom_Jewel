/**
 * Rhino .3dm writer, via McNeel's own `rhino3dm` (openNURBS compiled to
 * WASM). It carries exactly the curves the DXF does (lib/laser-export.ts):
 * closed polylines on the Z=0 plane, in millimetres, Y-up, on two layers —
 * CUT (red) for the outline and the ring's hole, ENGRAVE (black) for the
 * drawing — so the CAD operator can pick each operation as a whole. No
 * surfaces or depth: a 2D drawing has none to give, and extruding the cut
 * curves is the operator's step in Rhino.
 *
 * Written as a Rhino 5 file: the workshop runs Rhino 5, which refuses the
 * default (Rhino 8) file as "created by a newer version of Rhinoceros".
 * Every later Rhino opens it.
 */

import rhino3dm, { type File3dm, type RhinoModule } from 'rhino3dm';
import type { Point } from './svg-path-flatten';

if (typeof window !== 'undefined') {
  throw new Error('lib/rhino-export.ts was imported into a browser bundle. This module is server-only.');
}

const RHINO_FILE_VERSION = 5;

export type RhinoLayerName = 'CUT' | 'ENGRAVE';

export interface RhinoPolylineSpec {
  points: Point[];
  layer: RhinoLayerName;
  closed: boolean;
}

// The WASM module is loaded once per process and reused.
let modulePromise: Promise<RhinoModule> | null = null;
function getRhino(): Promise<RhinoModule> {
  modulePromise ??= rhino3dm();
  return modulePromise;
}

function addLayer(rhino: RhinoModule, doc: File3dm, name: RhinoLayerName, color: { r: number; g: number; b: number; a: number }): number {
  const layer = new rhino.Layer();
  layer.name = name;
  layer.color = color;
  return doc.layers().add(layer);
}

export async function buildRhino3dm(polylines: RhinoPolylineSpec[]): Promise<Uint8Array> {
  const rhino = await getRhino();
  const doc = new rhino.File3dm();
  doc.settings().modelUnitSystem = rhino.UnitSystem.Millimeters;
  doc.settings().modelAbsoluteTolerance = 0.001;

  const layerIndex: Record<RhinoLayerName, number> = {
    CUT: addLayer(rhino, doc, 'CUT', { r: 255, g: 0, b: 0, a: 255 }),
    ENGRAVE: addLayer(rhino, doc, 'ENGRAVE', { r: 0, g: 0, b: 0, a: 255 }),
  };

  for (const spec of polylines) {
    const points = spec.points.map((p) => [p.x, p.y, 0]);
    if (spec.closed && points.length > 1) {
      const first = points[0];
      const last = points[points.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) points.push([...first]);
    }
    if (points.length < 2) continue;
    const curve = new rhino.PolylineCurve(points);
    const attributes = new rhino.ObjectAttributes();
    attributes.layerIndex = layerIndex[spec.layer];
    doc.objects().addCurve(curve, attributes);
  }

  const options = new rhino.File3dmWriteOptions();
  options.version = RHINO_FILE_VERSION;
  return doc.toByteArrayOptions(options);
}
