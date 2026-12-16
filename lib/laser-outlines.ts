/**
 * Lines made ready for a laser: which points of the cut outlines are kept and
 * which way round each runs, and the order the engraving is drawn in. Plain
 * geometry in millimetres, Y up; lib/laser-export.ts feeds it and writes the
 * result out.
 */

import type { EtchLine } from './etch-lines';
import { insidePolygon, signedArea, windTo } from './pendant-geometry';
import { simplifyPolyline, type Point } from './svg-path-flatten';

/**
 * Flattened outlines simplified to `simplifyMm`, without the repeated last
 * point a closed path is flattened with (a closed outline joins itself; the
 * repeat is a zero-length move), and without any of fewer than three points.
 */
export function laserOutlines(lines: Point[][], simplifyMm: number): Point[][] {
  const outlines: Point[][] = [];
  for (const line of lines) {
    const points = simplifyPolyline(line, simplifyMm);
    const first = points[0];
    const last = points[points.length - 1];
    if (points.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) points.pop();
    if (points.length >= 3) outlines.push(points);
  }
  return outlines;
}

/**
 * Each outline turned the way CAD and laser programs expect: an outer edge
 * anticlockwise, a hole in it clockwise, an island inside that hole
 * anticlockwise again. It is how a program that offsets the cut for the width
 * of its beam tells the metal from the waste.
 */
export function windByNesting(outlines: Point[][]): Point[][] {
  const areas = outlines.map((outline) => Math.abs(signedArea(outline)));
  const boxes = outlines.map((outline) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of outline) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return { minX, minY, maxX, maxY };
  });
  return outlines.map((outline, i) => {
    // How many larger outlines this one sits inside. Traced outlines never
    // cross, so one of its points stands for all of it.
    const p = outline[0];
    let depth = 0;
    for (let j = 0; j < outlines.length; j++) {
      const box = boxes[j];
      if (j === i || areas[j] <= areas[i]) continue;
      if (p.x < box.minX || p.x > box.maxX || p.y < box.minY || p.y > box.maxY) continue;
      if (insidePolygon(p, outlines[j])) depth++;
    }
    return windTo(outline, depth % 2 === 0);
  });
}

/**
 * The lines in an order that keeps the laser's idle travel short: always the
 * nearest one next, started from whichever end is nearer. In the order they
 * were found the head crossed the pendant between almost every pair of them,
 * further than it spent drawing.
 */
export function orderForTravel(lines: EtchLine[]): EtchLine[] {
  // ponytail: greedy nearest-next, not the shortest possible tour; a 2-opt pass would trim it further if a machine's time ever hangs on it.
  const left = lines.slice();
  const ordered: EtchLine[] = [];
  let at: Point = { x: 0, y: 0 }; // the machine's origin
  const away = (p: Point) => (p.x - at.x) ** 2 + (p.y - at.y) ** 2;
  while (left.length > 0) {
    let best = 0;
    let bestDistance = Infinity;
    let fromEnd = false;
    for (let i = 0; i < left.length; i++) {
      const { points, closed } = left[i];
      const start = away(points[0]);
      const end = closed ? Infinity : away(points[points.length - 1]);
      if (Math.min(start, end) < bestDistance) {
        best = i;
        bestDistance = Math.min(start, end);
        fromEnd = end < start;
      }
    }
    const line = left[best];
    left[best] = left[left.length - 1]; // order of `left` does not matter, and this is quicker than closing the gap
    left.pop();
    const points = fromEnd ? line.points.slice().reverse() : line.points;
    ordered.push({ points, closed: line.closed });
    at = line.closed ? points[0] : points[points.length - 1];
  }
  return ordered;
}
