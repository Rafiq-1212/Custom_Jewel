/**
 * Closed outlines made ready for a laser: which points are kept, which way
 * round each outline runs, and the order they are drawn in. Plain geometry in
 * millimetres, Y up; lib/laser-export.ts feeds it and writes the result out.
 */

import { insidePolygon, signedArea, windTo } from './pendant-geometry';
import { simplifyPolyline, type Point } from './svg-path-flatten';

/**
 * Flattened outlines simplified to `simplifyMm`, without the repeated last
 * point a closed path is flattened with (a closed outline joins itself; the
 * repeat is a zero-length move), and without any outline of fewer than three
 * points or under `minAreaMm2`.
 */
export function laserOutlines(lines: Point[][], simplifyMm: number, minAreaMm2 = 0): Point[][] {
  const outlines: Point[][] = [];
  for (const line of lines) {
    const points = simplifyPolyline(line, simplifyMm);
    const first = points[0];
    const last = points[points.length - 1];
    if (points.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-6) points.pop();
    if (points.length >= 3 && Math.abs(signedArea(points)) >= minAreaMm2) outlines.push(points);
  }
  return outlines;
}

/**
 * Each outline turned the way CAD and laser programs expect: an outer edge
 * anticlockwise, a hole in it clockwise, an island inside that hole
 * anticlockwise again. The tracer hands every outline over running the same
 * way, which only reads correctly to a program that fills by counting
 * crossings; one that goes by direction filled the holes in, and one that
 * offsets a path for the width of its beam had no way to tell inside from out.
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
 * The outlines in an order that keeps the laser's idle travel short: always
 * the nearest one next, entered at its corner nearest to where the last one
 * ended. In the tracer's own order the head of a portrait crossed the pendant
 * between almost every pair of shapes, twice as far as it spent drawing.
 */
export function orderForTravel(outlines: Point[][]): Point[][] {
  // ponytail: greedy nearest-next, not the shortest possible tour; a 2-opt pass would trim it further if a machine's time ever hangs on it.
  const left = outlines.slice();
  const ordered: Point[][] = [];
  let at: Point = { x: 0, y: 0 }; // the machine's origin
  while (left.length > 0) {
    let best = 0;
    let bestCorner = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < left.length; i++) {
      const outline = left[i];
      for (let k = 0; k < outline.length; k++) {
        const dx = outline[k].x - at.x;
        const dy = outline[k].y - at.y;
        const distance = dx * dx + dy * dy;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = i;
          bestCorner = k;
        }
      }
    }
    const [outline] = left.splice(best, 1);
    ordered.push([...outline.slice(bestCorner), ...outline.slice(0, bestCorner)]);
    at = outline[bestCorner];
  }
  return ordered;
}
