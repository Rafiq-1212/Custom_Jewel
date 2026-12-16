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
 *   strokes   thinned to one pixel and followed, straight on through
 *             crossings so that the beam starts and stops as little as it can
 *   crowding  where lines run side by side closer than `spacing`, the shorter
 *             is left out: burnt, the two would be one thick line
 *   shading   ink too wide to be a stroke, or strokes too crowded to be told
 *             apart (hair, a beard, an eye, a solid black), is shaded the way
 *             an engraver would: fine lines an even distance apart that run
 *             the way the strands do, and stop where the drawing is white
 *
 * Arithmetic on pixels; no model is asked anything. Everything is in pixels
 * of the mask handed in, Y down.
 */

import { roundClose, roundDilate, roundErode, squaredDistanceTo } from './distance-transform';
import { simplifyPolyline, type Point } from './svg-path-flatten';

export interface EtchLine {
  points: Point[];
  closed: boolean;
}

export interface EtchOptions {
  /** Ink wider than this is shaded; anything finer is a stroke. */
  solidWidth: number;
  /** Strokes with less white than this between them are shaded as one. */
  crowded: number;
  /** The least distance between two strokes running side by side. */
  spacing: number;
  /** Distance between the lines of shading. */
  shading: number;
  /** Lines shorter than this are left out, or drawn out to it if they are a dot of their own. */
  minLength: number;
  /** How far a line may be moved by dropping points from it. */
  tolerance: number;
}

/** Two lines meeting at a crossing are one if they turn by less than this. */
const STRAIGHT_ON = (50 * Math.PI) / 180;
/** How far back along a line its direction is read, and each way its points are averaged. */
const DIRECTION_PX = 8;
const SMOOTH_PX = 4;
/** A line of shading carries on over a nick of white this long; a longer one is a highlight, and ends it. */
const NICK_PX = 2;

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

/** `field` averaged over a square of `radius` each way, in place. */
function blur(field: Float32Array, w: number, h: number, radius: number): void {
  const run = new Float32Array(Math.max(w, h));
  const along = (start: number, stride: number, n: number) => {
    let sum = 0;
    for (let i = 0; i < Math.min(radius, n); i++) sum += field[start + i * stride];
    for (let i = 0; i < n; i++) {
      if (i + radius < n) sum += field[start + (i + radius) * stride];
      if (i - radius - 1 >= 0) sum -= field[start + (i - radius - 1) * stride];
      run[i] = sum / (2 * radius + 1);
    }
    for (let i = 0; i < n; i++) field[start + i * stride] = run[i];
  };
  for (let y = 0; y < h; y++) along(y * w, 1, w);
  for (let x = 0; x < w; x++) along(x, w, h);
}

/**
 * Lines `gap` apart over the ink inside `area`, running the way the strokes
 * there do: evenly spaced streamlines (Jobard & Lefer), each one seeding its
 * neighbours either side.
 */
function shade(ink: Uint8Array, area: Uint8Array, depth: Float32Array, w: number, h: number, gap: number, shortest: number): Point[][] {
  // Which way the strokes run: across the steepest change from ink to white,
  // read close by, and from further off where close by is all black.
  const soft = Float32Array.from(ink);
  blur(soft, w, h, 1);
  const xx = new Float32Array(w * h);
  const yy = new Float32Array(w * h);
  const xy = new Float32Array(w * h);
  for (let i = w + 1; i < w * h - w - 1; i++) {
    const gx = soft[i + 1] - soft[i - 1];
    const gy = soft[i + w] - soft[i - w];
    xx[i] = gx * gx;
    yy[i] = gy * gy;
    xy[i] = gx * gy;
  }
  const near = Math.max(2, Math.round(gap));
  for (const field of [xx, yy, xy]) {
    blur(field, w, h, near);
    const far = field.slice();
    blur(far, w, h, near * 4);
    for (let i = 0; i < field.length; i++) field[i] += far[i] * 0.1;
  }

  const taken = new Uint8Array(w * h); // 1: too near a line to start another; 2: too near to carry on
  const discOf = (r: number) => {
    const offsets: number[] = [];
    const n = Math.ceil(r);
    for (let y = -n; y <= n; y++) for (let x = -n; x <= n; x++) if (x * x + y * y < r * r) offsets.push(y * w + x);
    return offsets;
  };
  const start = discOf(gap * 0.9);
  const stop = discOf(gap * 0.65);
  const pixelAt = (x: number, y: number) => (x < 1 || y < 1 || x >= w - 1 || y >= h - 1 ? -1 : Math.floor(y) * w + Math.floor(x));
  const visited = new Int32Array(w * h);
  let turn = 0;
  const follow = (from: Point, sign: number): Point[] => {
    const path: Point[] = [];
    let { x, y } = from;
    let dx = 0;
    let dy = 0;
    let white = 0;
    const end = () => path.slice(0, path.length - white);
    for (;;) {
      const i = pixelAt(x, y);
      const angle = 0.5 * Math.atan2(2 * xy[i], xx[i] - yy[i]) + Math.PI / 2;
      let nx = Math.cos(angle);
      let ny = Math.sin(angle);
      if (path.length === 0 ? sign < 0 : nx * dx + ny * dy < 0) {
        nx = -nx;
        ny = -ny;
      }
      // A turn this sharp is the direction being lost, not a strand bending.
      if (path.length > 0 && nx * dx + ny * dy < 0.7) return end();
      dx = nx;
      dy = ny;
      x += dx;
      y += dy;
      const j = pixelAt(x, y);
      if (j < 0 || !area[j] || taken[j] === 2) return end();
      white = ink[j] ? 0 : white + 1;
      if (white > NICK_PX) return end();
      if (j !== i) {
        if (visited[j] === turn) return end(); // back round on itself
        visited[j] = turn;
      }
      path.push({ x, y });
    }
  };

  const lines: Point[][] = [];
  const queue: Point[] = [];
  const draw = (seed: Point) => {
    const i = pixelAt(seed.x, seed.y);
    if (i < 0 || !ink[i] || !area[i] || taken[i]) return;
    turn++;
    visited[i] = turn;
    const ahead = follow(seed, 1);
    const line = [...follow(seed, -1).reverse(), seed, ...ahead];
    if (line.length < shortest) return;
    lines.push(line);
    for (const [offsets, mark] of [[start, 1], [stop, 2]] as const) {
      for (const p of line) {
        const at = pixelAt(p.x, p.y);
        for (const d of offsets) if (at + d >= 0 && at + d < taken.length && taken[at + d] < mark) taken[at + d] = mark;
      }
    }
    for (let k = 2; k < line.length - 2; k += 3) {
      const dx = line[k + 2].x - line[k - 2].x;
      const dy = line[k + 2].y - line[k - 2].y;
      const length = Math.hypot(dx, dy) || 1;
      for (const side of [gap, -gap]) queue.push({ x: line[k].x - (dy / length) * side, y: line[k].y + (dx / length) * side });
    }
  };
  // Seeded from the middle of the strands outward, so that a line runs down a strand and not along its edge.
  const seeds: number[] = [];
  for (let i = 0; i < ink.length; i++) if (ink[i] && area[i]) seeds.push(i);
  const rank = (i: number) => Math.min(depth[i], (gap * gap) / 4);
  seeds.sort((a, b) => rank(b) - rank(a) || a - b);
  for (const i of seeds) {
    draw({ x: (i % w) + 0.5, y: Math.floor(i / w) + 0.5 });
    for (let q = 0; q < queue.length; q++) draw(queue[q]);
    queue.length = 0;
  }
  return lines;
}

/** Every line through `ink` a laser should follow (1 = ink). */
export function etchLines(ink: Uint8Array, w: number, h: number, options: EtchOptions): EtchLine[] {
  const { solidWidth, crowded, spacing, shading, minLength, tolerance } = options;
  const toPoints = (pixels: number[]): Point[] => pixels.map((i) => ({ x: (i % w) + 0.5, y: Math.floor(i / w) + 0.5 }));
  const lines: EtchLine[] = [];
  const add = (points: Point[], closed: boolean) => {
    const even = smooth(points, closed);
    if (!closed) lines.push({ points: simplifyPolyline(even, tolerance), closed });
    else lines.push({ points: simplifyPolyline([...even, even[0]], tolerance).slice(0, -1), closed });
  };

  const solid = roundDilate(roundErode(roundClose(ink, w, h, crowded / 2), w, h, solidWidth / 2), w, h, solidWidth / 2);
  // A small mark of its own, such as a bindi, has no room for shading: it is drawn as a dot or a stroke.
  const seen = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i] || seen[i]) continue;
    const mark = [i];
    let [left, right, bottom] = [i % w, i % w, 0];
    seen[i] = 1;
    for (let k = 0; k < mark.length; k++) {
      const x = mark[k] % w;
      const y = Math.floor(mark[k] / w);
      [left, right, bottom] = [Math.min(left, x), Math.max(right, x), Math.max(bottom, y)];
      for (const j of [x > 0 ? mark[k] - 1 : -1, x < w - 1 ? mark[k] + 1 : -1, mark[k] - w, mark[k] + w]) {
        if (!ink[j] || seen[j]) continue;
        seen[j] = 1;
        mark.push(j);
      }
    }
    if (Math.max(right - left, bottom - Math.floor(i / w)) < solidWidth * 2) for (const j of mark) solid[j] = 0;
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

  for (const line of shade(ink, solid, depth, w, h, shading, minLength * 0.75)) add(line, false);
  return lines;
}
