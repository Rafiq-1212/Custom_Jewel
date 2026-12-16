/**
 * The engraving as single lines for a laser to follow once each.
 *
 * Tracing the edges of the ink gives two lines for every pen stroke, one down
 * each side. Run as they are, both burn and the stroke comes out twice as
 * heavy; filled, half the strokes of a 25 mm portrait are thinner than the
 * spot and the hair closes into a black slab. So a stroke becomes the one
 * line down its middle, and its width on the metal is the laser's own: the
 * finest the machine can make.
 *
 *   strokes   ink no wider than about a spot and a half is thinned to the
 *             one line down its middle, followed straight on through
 *             crossings so that the beam starts and stops as little as it can
 *   crowding  where lines run side by side closer than `spacing`, the shorter
 *             is left out: burnt, the two would be one thick line
 *   fill      anything wider (a pupil, an eyebrow, the black of hair) keeps
 *             its own shape: rings follow its edge inward, the first half a
 *             spot inside it so that the burn stops where the ink does, and
 *             the rest close enough together to burn it solid
 *
 * Arithmetic on pixels; no model is asked anything. Everything is in pixels
 * of the mask handed in, Y down.
 */

import { roundDilate, roundErode, squaredDistanceTo } from './distance-transform';
import { simplifyPolyline, type Point } from './svg-path-flatten';

export interface EtchLine {
  points: Point[];
  closed: boolean;
}

export interface EtchOptions {
  /** How wide a line the laser burns. */
  spot: number;
  /** The least distance between two strokes running side by side. */
  spacing: number;
  /** Lines shorter than this are left out, or drawn out to it if they are a dot of their own. */
  minLength: number;
  /** How far a line may be moved by dropping points from it. */
  tolerance: number;
}

/** The rings filling a wide patch are this many spots apart: close enough that no bare speck is left between them. */
const RING_STEP = 0.75;
/** Two lines meeting at a crossing are one if they turn by less than this. */
const STRAIGHT_ON = (50 * Math.PI) / 180;
/** How far back along a line its direction is read, and each way its points are averaged. */
const DIRECTION_PX = 8;
const SMOOTH_PX = 4;

/** Thins `mask` to lines one pixel wide, keeping what is joined joined (Zhang & Suen). */
function thin(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = mask.slice();
  // A clear border, so no neighbour is ever looked up outside the image.
  for (let x = 0; x < w; x++) out[x] = out[(h - 1) * w + x] = 0;
  for (let y = 0; y < h; y++) out[y * w] = out[y * w + w - 1] = 0;
  const ring = [-w, -w + 1, 1, w + 1, w, w - 1, -1, -w - 1]; // clockwise from north
  let live: number[] = [];
  for (let i = 0; i < out.length; i++) if (out[i]) live.push(i);

  for (let changed = true; changed; ) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const remove: number[] = [];
      for (const i of live) {
        let count = 0;
        let rises = 0;
        for (let k = 0; k < 8; k++) {
          if (!out[i + ring[k]]) {
            if (out[i + ring[(k + 1) % 8]]) rises++;
          } else count++;
        }
        if (count < 2 || count > 6 || rises !== 1) continue;
        const n = out[i - w];
        const e = out[i + 1];
        const s = out[i + w];
        const o = out[i - 1];
        if (pass === 0 ? (n && e && s) || (e && s && o) : (n && e && o) || (n && s && o)) continue;
        remove.push(i);
      }
      for (const i of remove) out[i] = 0;
      if (remove.length) {
        changed = true;
        live = live.filter((i) => out[i]);
      }
    }
  }
  // What is left is still two pixels thick at each step of a slanting line,
  // which would read as one long crossing. A pixel whose neighbours are all
  // joined to each other without it can go; the last of a line, with only one
  // neighbour, stays.
  for (const i of live) {
    let count = 0;
    let groups = 0;
    for (let k = 0; k < 8; k++) {
      if (out[i + ring[k]]) count++;
      if (k % 2 === 0 && !out[i + ring[k]] && (out[i + ring[k + 1]] || out[i + ring[(k + 2) % 8]])) groups++;
    }
    if (count > 1 && groups === 1) out[i] = 0;
  }
  return out;
}

interface Branch {
  pixels: number[];
  /** The crossing at each end, or -1 where the line simply ends. */
  ends: [number, number];
  closed: boolean;
}

/** Follows one-pixel lines from crossing to crossing. */
function branchesOf(lines: Uint8Array, w: number): Branch[] {
  const ring = [-w, 1, w, -1, -w + 1, w + 1, w - 1, -w - 1]; // sides first
  const near = (i: number) => ring.map((d) => i + d).filter((j) => lines[j]);
  const degree = new Map<number, number>();
  const pixels: number[] = [];
  for (let i = 0; i < lines.length; i++) if (lines[i]) pixels.push(i);
  for (const i of pixels) degree.set(i, near(i).length);

  // Pixels where three or more lines meet, gathered into one crossing each.
  const crossing = new Map<number, number>();
  let crossings = 0;
  for (const i of pixels) {
    if ((degree.get(i) as number) < 3 || crossing.has(i)) continue;
    const id = crossings++;
    const stack = [i];
    crossing.set(i, id);
    while (stack.length) {
      for (const j of near(stack.pop() as number)) {
        if ((degree.get(j) as number) < 3 || crossing.has(j)) continue;
        crossing.set(j, id);
        stack.push(j);
      }
    }
  }

  const used = new Set<number>();
  const branches: Branch[] = [];
  /** On from `from` until a crossing, an end, or back round to the start. */
  const follow = (from: number, came: number): { path: number[]; end: number; looped: boolean } => {
    const path = [from];
    used.add(from);
    for (let at = from, last = came; ; ) {
      const next = near(at).filter((j) => j !== last);
      const meet = next.find((j) => crossing.has(j));
      if (meet !== undefined && !(path.length === 1 && came >= 0 && crossing.get(meet) === crossing.get(came))) {
        path.push(meet);
        return { path, end: crossing.get(meet) as number, looped: false };
      }
      const on = next.find((j) => !used.has(j) && !crossing.has(j));
      if (on === undefined) return { path, end: -1, looped: path.length > 2 && near(at).includes(from) };
      used.add(on);
      path.push(on);
      last = at;
      at = on;
    }
  };
  for (const [i, id] of crossing) {
    for (const j of near(i)) {
      if (used.has(j) || crossing.has(j)) continue;
      const { path, end } = follow(j, i);
      branches.push({ pixels: [i, ...path], ends: [id, end], closed: false });
    }
  }
  for (const i of pixels) {
    if (used.has(i) || crossing.has(i) || (degree.get(i) as number) > 1) continue;
    branches.push({ pixels: follow(i, -1).path, ends: [-1, -1], closed: false });
  }
  for (const i of pixels) {
    if (used.has(i) || crossing.has(i)) continue;
    const { path, looped } = follow(i, -1);
    branches.push({ pixels: path, ends: [-1, -1], closed: looped });
  }
  return branches;
}

/** Joins the branches that run straight on through each crossing into single lines. */
function joinThroughCrossings(branches: Branch[], w: number): Branch[] {
  const at = new Map<number, Array<{ branch: number; end: 0 | 1; angle: number }>>();
  branches.forEach((b, branch) => {
    for (const end of [0, 1] as const) {
      if (b.ends[end] < 0) continue;
      const n = b.pixels.length;
      const tip = b.pixels[end ? n - 1 : 0];
      const back = b.pixels[end ? Math.max(0, n - 1 - DIRECTION_PX) : Math.min(n - 1, DIRECTION_PX)];
      const angle = Math.atan2(Math.floor(back / w) - Math.floor(tip / w), (back % w) - (tip % w));
      const list = at.get(b.ends[end]) ?? [];
      list.push({ branch, end, angle });
      at.set(b.ends[end], list);
    }
  });
  const key = (branch: number, end: number) => branch * 2 + end;
  const partner = new Map<number, number>();
  for (const list of at.values()) {
    const pairs: Array<{ a: number; b: number; turn: number }> = [];
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        let turn = Math.abs(list[i].angle - list[j].angle);
        turn = Math.PI - (turn > Math.PI ? 2 * Math.PI - turn : turn);
        if (turn < STRAIGHT_ON) pairs.push({ a: key(list[i].branch, list[i].end), b: key(list[j].branch, list[j].end), turn });
      }
    }
    pairs.sort((p, q) => p.turn - q.turn);
    for (const { a, b } of pairs) {
      if (partner.has(a) || partner.has(b)) continue;
      partner.set(a, b);
      partner.set(b, a);
    }
  }

  const done = new Set<number>();
  const joined: Branch[] = [];
  const walk = (branch: number, enterAt: 0 | 1) => {
    const pixels: number[] = [];
    const first = key(branch, enterAt);
    for (let b = branch, end = enterAt; ; ) {
      done.add(b);
      pixels.push(...(end === 0 ? branches[b].pixels : [...branches[b].pixels].reverse()));
      const on = partner.get(key(b, 1 - end));
      if (on === undefined || done.has(on >> 1)) {
        joined.push({ pixels, ends: [branches[branch].ends[enterAt], branches[b].ends[1 - end]], closed: branches[b].closed || on === first });
        return;
      }
      b = on >> 1;
      end = (on & 1) as 0 | 1;
    }
  };
  // Lines with a loose end first, from that end; what is left runs in a ring.
  branches.forEach((_, i) => {
    if (done.has(i)) return;
    if (!partner.has(key(i, 0))) walk(i, 0);
    else if (!partner.has(key(i, 1))) walk(i, 1);
  });
  branches.forEach((_, i) => {
    if (!done.has(i)) walk(i, 0);
  });
  return joined;
}

/** Pixel steps evened out into the line they stand for. The ends of an open line stay where they are. */
function smooth(points: Point[], closed: boolean): Point[] {
  const n = points.length;
  return points.map((p, i) => {
    const reach = closed ? Math.min(SMOOTH_PX, Math.floor((n - 1) / 2)) : Math.min(SMOOTH_PX, i, n - 1 - i);
    if (reach < 1) return p;
    let x = 0;
    let y = 0;
    for (let k = -reach; k <= reach; k++) {
      const q = points[(i + k + n) % n];
      x += q.x;
      y += q.y;
    }
    return { x: x / (2 * reach + 1), y: y / (2 * reach + 1) };
  });
}

/**
 * The closed lines along which `field` equals `level` (marching squares), each
 * point placed between two pixels by how far each is from the level. Outside
 * the picture counts as below every level, so every line closes.
 */
function isolines(field: Float32Array, w: number, h: number, level: number): Point[][] {
  const value = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -Infinity : field[y * w + x]);
  const edgeId = (x: number, y: number, upright: 0 | 1) => ((y + 1) * (w + 2) + x + 1) * 2 + upright;
  const next = new Map<number, number>();
  const at = new Map<number, Point>();
  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      // Most cells are all above or all below: skip them before building anything.
      const above = +(value(x, y) > level) + +(value(x + 1, y) > level) + +(value(x + 1, y + 1) > level) + +(value(x, y + 1) > level);
      if (above === 0 || above === 4) continue;
      // Round the four pixel centres of the cell clockwise; note where each side crosses the level.
      const corners: Array<[number, number]> = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
      const sides = [edgeId(x, y, 0), edgeId(x + 1, y, 1), edgeId(x, y + 1, 0), edgeId(x, y, 1)];
      const values = corners.map(([cx, cy]) => value(cx, cy));
      const crossings: Array<{ id: number; enters: boolean }> = [];
      for (let k = 0; k < 4; k++) {
        const [p, q] = [values[k], values[(k + 1) % 4]];
        if (p > level === q > level) continue;
        const id = sides[k];
        if (!at.has(id)) {
          const t = p === -Infinity ? 0 : q === -Infinity ? 1 : (level - p) / (q - p);
          const [a, b] = [corners[k], corners[(k + 1) % 4]];
          at.set(id, { x: a[0] + 0.5 + t * (b[0] - a[0]), y: a[1] + 0.5 + t * (b[1] - a[1]) });
        }
        crossings.push({ id, enters: q > level });
      }
      if (!crossings.length) continue;
      while (!crossings[0].enters) crossings.push(crossings.shift() as { id: number; enters: boolean });
      const [c0, c1, c2, c3] = crossings.map((c) => c.id);
      if (crossings.length === 2) next.set(c0, c1);
      // Two corners above and two below, diagonally: the middle of the cell decides which pairs join.
      else if (values.reduce((sum, v) => sum + v, 0) / 4 > level) next.set(c0, c3).set(c2, c1);
      else next.set(c0, c1).set(c2, c3);
    }
  }
  const lines: Point[][] = [];
  for (const start of next.keys()) {
    if (!at.has(start)) continue;
    const line: Point[] = [];
    for (let id: number | undefined = start; id !== undefined && at.has(id); id = next.get(id)) {
      line.push(at.get(id) as Point);
      at.delete(id);
    }
    lines.push(line);
  }
  return lines;
}

/** Every line through `ink` a laser should follow (1 = ink). */
export function etchLines(ink: Uint8Array, w: number, h: number, options: EtchOptions): EtchLine[] {
  const { spot, spacing, minLength, tolerance } = options;
  const toPoints = (pixels: number[]): Point[] => pixels.map((i) => ({ x: (i % w) + 0.5, y: Math.floor(i / w) + 0.5 }));
  const lines: EtchLine[] = [];
  const add = (points: Point[], closed: boolean) => {
    const even = smooth(points, closed);
    if (!closed) lines.push({ points: simplifyPolyline(even, tolerance), closed });
    else lines.push({ points: simplifyPolyline([...even, even[0]], tolerance).slice(0, -1), closed });
  };

  // A line half a spot in from the edge of the ink burns right up to it and no further.
  const edge = spot / 2;
  const step = spot * RING_STEP;
  // Ink with room for a ring and some to spare is filled, if it is part of a
  // patch wider still: hair, an eyebrow, a pupil, a bindi. A line that is
  // only now and then that wide (a jaw, a lid) stays one line all along.
  const open = (radius: number) => roundDilate(roundErode(ink, w, h, radius), w, h, radius);
  const loose = open(edge + step / 2);
  const solid = open(edge + 1.5 * step);
  const grow: number[] = [];
  for (let i = 0; i < solid.length; i++) if (solid[i]) grow.push(i);
  while (grow.length) {
    const i = grow.pop() as number;
    for (const j of [i - 1, i + 1, i - w, i + w]) {
      if (j < 0 || j >= solid.length || solid[j] || !loose[j]) continue;
      solid[j] = 1;
      grow.push(j);
    }
  }
  const depth = squaredDistanceTo(ink, w, h, 0); // squared distance to the edge of the ink

  // Strokes.
  const middle = thin(ink, w, h);
  for (let i = 0; i < middle.length; i++) if (solid[i]) middle[i] = 0;
  const touchesSolid = (i: number) => [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1].some((d) => solid[i + d]);
  // Thinning a stroke with a rough edge leaves whiskers: branches no longer than the stroke is wide.
  const kept = branchesOf(middle, w).filter((b) => {
    if (b.closed || b.ends.every((e) => e < 0) || b.ends.every((e) => e >= 0)) return true;
    const tip = b.ends[0] >= 0 ? b.pixels[0] : b.pixels[b.pixels.length - 1];
    return b.pixels.length > Math.sqrt(depth[tip]) * 1.5 + 2;
  });
  const strokes = joinThroughCrossings(kept, w).sort((a, b) => b.pixels.length - a.pixels.length);

  // Longest first, each claims the ground within `spacing` of it.
  const claimed = new Uint8Array(w * h);
  const reach = Math.ceil(spacing) - 1;
  const disc: number[] = [];
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) if (x * x + y * y < spacing * spacing) disc.push(y * w + x);
  const claim = (pixels: number[]) => {
    for (const i of pixels) for (const d of disc) if (i + d >= 0 && i + d < claimed.length) claimed[i + d] = 1;
  };
  for (const { pixels, ends, closed } of strokes) {
    if (pixels.length < minLength) {
      const i = pixels[pixels.length >> 1];
      const alone = ends.every((e) => e < 0) && !touchesSolid(pixels[0]) && !touchesSolid(pixels[pixels.length - 1]);
      // A short piece running into a filled patch joins the two: without it the line has a gap.
      if (touchesSolid(pixels[0]) || touchesSolid(pixels[pixels.length - 1])) {
        if (!claimed[i]) {
          add(toPoints(pixels), false);
          claim(pixels);
        }
        continue;
      }
      // A dot drawn on purpose is wider than a stray pixel or two.
      if (!alone || depth[i] < 4 || claimed[i]) continue;
      const [c] = toPoints([i]);
      const r = Math.sqrt(depth[i]) / 2;
      // A round dot is a small ring, which burns to its full width; a smaller one a tick.
      lines.push(
        r >= 1.5
          ? { points: Array.from({ length: 8 }, (_, k) => ({ x: c.x + r * Math.cos((k * Math.PI) / 4), y: c.y + r * Math.sin((k * Math.PI) / 4) })), closed: true }
          : { points: [{ x: c.x - minLength / 3, y: c.y }, { x: c.x + minLength / 3, y: c.y }], closed: false },
      );
      claim([i]);
      continue;
    }
    // A stretch on claimed ground is left out if it is long enough to be running alongside; a short one is only crossing over.
    const runs: number[][] = [];
    let run: number[] = [];
    let dropped = false;
    for (let a = 0; a < pixels.length; ) {
      const taken = claimed[pixels[a]];
      let b = a;
      while (b < pixels.length && claimed[pixels[b]] === taken) b++;
      if (taken && b - a > spacing * 2.5) {
        dropped = true;
        runs.push(run);
        run = [];
      } else run.push(...pixels.slice(a, b));
      a = b;
    }
    runs.push(run);
    for (const part of runs) {
      if (part.length < minLength) continue;
      add(toPoints(part), closed && !dropped);
      claim(part);
    }
  }

  // Fill.
  const inside = squaredDistanceTo(solid, w, h, 0);
  const field = Float32Array.from(inside, (d, i) => (solid[i] ? Math.sqrt(d) - 0.5 : -0.5));
  for (let level = edge; ; level += step) {
    const rings = isolines(field, w, h, level);
    if (!rings.length) break;
    for (const ring of rings) {
      const even = simplifyPolyline([...ring, ring[0]], tolerance).slice(0, -1);
      lines.push({ points: even.length >= 3 ? even : ring, closed: true });
    }
  }
  return lines;
}
