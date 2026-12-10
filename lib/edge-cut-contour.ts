/**
 * Traces the Silhouette Cut boundary out of the existing `masterSketch`.
 * Never a second AI call, and never the raw photo. Runs once per generated
 * sketch and is cached from then on; nothing about switching design/shape
 * or dragging the zoom/position/rotation sliders ever calls this again.
 *
 * WHY THE SKETCH AND NOT THE PHOTO. An earlier version traced the boundary
 * from the original uploaded photo, reasoning that a photographic
 * subject/background split is cleaner than sparse line art. Verified on a
 * real customer photo (a couple in an arcade) that this is wrong in
 * principle, not just in degree: Gemini *re-composes* the scene — it
 * re-crops, re-frames and re-proportions the people — so even a perfect
 * photo silhouette describes a different picture than the sketch it is
 * meant to bound. The result was a boundary that sliced through the man's
 * face while leaving a floating island above it. A busy background makes
 * the photo segmentation itself fail on top of that. The sketch is what
 * actually gets cut, so the sketch is the only thing its boundary can be
 * traced from — aligned by construction, and it also keeps working after a
 * reload, since the sketch is the one asset that is persisted.
 *
 * The master sketch is line art with a transparent background
 * (lib/image-processing.ts): only the ink is opaque, and the faces, shirts
 * and paper inside the outline are as transparent as the background. So the
 * mask has to be made solid before it can be traced (lib/silhouette-
 * geometry.ts throughout):
 *
 *   decode + downsample -> alpha threshold (ink mask)
 *   -> dilate by a small bridge radius: seals the hairline gaps between
 *      hatching strokes and any small break in the outline, so the interior
 *      is actually enclosed
 *   -> sealBorderGaps: where the subject is cut off by the image edge (a
 *      chest-up torso meeting the bottom row), the edge itself becomes the
 *      closing stroke — otherwise the fill below would leak in through it
 *   -> fillHoles: everything not reachable from the border is subject. This
 *      is what fills the faces/clothes, without growing the outer boundary
 *      or closing the real gap between two heads
 *   -> erode by (bridge radius - 1): undoes the dilation's bloat so the outer
 *      boundary sits back on the ink's own edge, leaving ~1px so the outline
 *      stroke itself is never shaved by the clip
 *   -> keep the largest connected component only (one pendant, one piece)
 *   -> offset by the CUT MARGIN as a true round (Euclidean) offset, then a
 *      pinhole-sized close: the client's production files cut a border a
 *      constant ~2.5% outside the ink that follows every contour of it
 *   -> trace, simplify, smooth the body outline
 *   -> the HANGING RING is sunk into the top of the outline deep enough to
 *      be attached on both sides, unioned in and filleted at both joins, so
 *      the traced cut path flows into it as one curve; its hole is returned
 *      separately (`holes`)
 *   -> map everything back into the sketch image's own local space, centred
 *      on the image's centre (the `drawImage(img, -w/2, -h/2)` convention),
 *      so `transformPoints` in lib/pendant-geometry.ts carries outline,
 *      ring and hole through whatever zoom/pan/rotation the customer applies.
 */

import type { Point, SilhouetteContour } from './pendant-geometry';
import { roundClose, roundDilate, roundErode } from './distance-transform';
import {
  boundingBoxOf,
  fillHoles,
  fillSpans,
  largestComponentMask,
  maskToSmoothContour,
  sealBorderGaps,
} from './silhouette-geometry';

/**
 * Analysis resolution. The cut line is built from this mask, so it must be
 * fine enough that hair tufts, ears and fingers survive as real contours —
 * at 450 px they blurred into lumps once offset and simplified.
 */
const MAX_ANALYSIS_DIM = 900;
const ALPHA_THRESHOLD = 24;
/**
 * Cut margin outside the ink, as a fraction of the sketch's larger
 * dimension — measured on the client's reference files, whose red line
 * sits a constant ~2.5% outside the artwork.
 */
const CUT_MARGIN_FRACTION = 0.025;
/**
 * A tiny round close after the offset removes pinholes and single-pixel
 * nicks only. Anything larger would fill the real concavities — the gap
 * between two heads, the notch under an ear — that the client's line keeps.
 */
const SMOOTHING_CLOSE_FRACTION = 0.006;
/**
 * Hanging ring, measured against the client's reference files: outer
 * diameter ~14% of the piece's width, hole ~55% of that, and the ring
 * overlapping the top of the outline by a little over half its radius. It
 * is kept as its own complete circle (see `SilhouetteContour.rings`).
 */
const RING_OUTER_FRACTION_OF_WIDTH = 0.07;
const RING_HOLE_RATIO = 0.55;
/**
 * How far the ring's bottom sinks below the outline's top on the LOWER of
 * its two sides (as a fraction of the ring radius). Both sides are measured
 * separately — see `extractSilhouetteContour` — so the ring is attached on
 * either side, never perched on one head with a gap over the other.
 */
const RING_ATTACH_DEPTH_RATIO = 0.35;
/** The ring never sinks more than this far (fraction of radius) into the HIGHER side. */
const RING_MAX_SINK_RATIO = 0.6;
/**
 * How far the ring may wander from the centre to find a high place to hang
 * from, as a cost: moving it this many pixels sideways is worth one pixel of
 * extra depth. The centre is not always the top of the piece — on a couple
 * standing slightly apart it is the V between their heads, and a ring hung
 * there sinks to the bottom of the V, which is halfway down the piece.
 * Verified on a two-head sketch with a gap: the hole came out 39% of the way
 * down the middle of the plate, where it reads as a second hole punched
 * through the artwork.
 *
 * Kept small on purpose. At 0.35 the ring still preferred the middle on two
 * people standing close together, and the middle of two heads is the dip
 * between them: the tab came out as a flat bar bridging the gap, which is
 * the awkward thing the client noticed. At 0.12 it moves onto one of the
 * heads (measured: from the centre to 26% of the width), where the fillet
 * has a crown to taper into, and a single head still keeps it centred.
 */
const RING_CENTRE_PULL = 0.12;
/**
 * Radius of the round close that fillets the two joins between ring and
 * outline, as a fraction of the ring radius. Raised from 0.6, which left the
 * ring meeting the piece on a hard shoulder. A straight-sided taper was
 * tried first and reverted: stamped over an outline narrower than itself it
 * stuck out as two points, which the client rightly called fangs. A round
 * close cannot do that — it only ever fills a concave corner.
 */
const RING_FILLET_RATIO = 1.2;
const RING_SEGMENTS = 72;
/** The bail's neck, at the hole's own height, as a fraction of the ring's radius. */
const RING_BAIL_NECK = 0.85;
/** How far it flares by the time it meets the piece, as a fraction of the ring's radius. */
const RING_BAIL_FLARE = 2.2;
/** ...but never wider than this share of the outline it lands on, so it cannot stick out. */
const RING_BAIL_INSET = 0.75;
/**
 * Curve simplification for the final trace: light, so the line keeps
 * following the ink rather than being rounded into blobs — the round
 * offset above already made it smooth.
 */
const TRACE_EPSILON_FRACTION = 0.0015;
const TRACE_SMOOTHING_ITERATIONS = 2;

/** Topmost foreground row within a horizontal band of columns, or `null` if the band is empty. */
function topOfBand(mask: Uint8Array, width: number, height: number, x0: number, x1: number): number | null {
  const from = Math.max(0, Math.floor(x0));
  const to = Math.min(width - 1, Math.ceil(x1));
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = from; x <= to; x++) if (mask[row + x] === 1) return y;
  }
  return null;
}

/** Paints a filled disc into `mask` (in place). */
function stampDisc(mask: Uint8Array, width: number, height: number, cx: number, cy: number, r: number): void {
  const r2 = r * r;
  const minY = Math.max(0, Math.floor(cy - r));
  const maxY = Math.min(height - 1, Math.ceil(cy + r));
  const minX = Math.max(0, Math.floor(cx - r));
  const maxX = Math.min(width - 1, Math.ceil(cx + r));
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      if (dx * dx + dy * dy <= r2) mask[y * width + x] = 1;
    }
  }
}

function circlePoints(cx: number, cy: number, r: number, segments: number): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    points.push({ x: cx + r * Math.cos(theta), y: cy + r * Math.sin(theta) });
  }
  return points;
}

/**
 * Grows the analysis canvas by `pad` on every side so the cut margin and the
 * ring have room above/around a sketch that is trimmed tight to its ink.
 */
function padMask(mask: Uint8Array, width: number, height: number, pad: number): Uint8Array {
  const paddedWidth = width + pad * 2;
  const out = new Uint8Array(paddedWidth * (height + pad * 2));
  for (let y = 0; y < height; y++) {
    out.set(mask.subarray(y * width, y * width + width), (y + pad) * paddedWidth + pad);
  }
  return out;
}

function decodeImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode the sketch image.'));
    image.src = src;
  });
}

/**
 * The tab under the ring, shaped like the bail on a catalogue pendant: narrow
 * at the top around the hole and flaring down to where it meets the piece.
 *
 * Its base is capped to the width of the outline it lands on. A straight
 * taper stamped without that cap was tried and reverted: wherever the piece
 * beneath was narrower than the taper, its two bottom corners stuck out past
 * the silhouette as points — fangs, as the client put it. Here the run of
 * outline under the ring is measured first and the flare kept inside it, so
 * there is nothing to stick out of.
 */
function stampBail(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radius: number,
  baseY: number,
): void {
  const top = Math.max(0, Math.round(cy));
  const bottom = Math.min(height - 1, Math.round(baseY));
  if (bottom <= top) return;

  // How wide the piece is under the ring, at the row the bail lands on.
  const row = bottom * width;
  const centre = Math.round(cx);
  if (centre < 0 || centre >= width) return;
  let left = centre;
  let right = centre;
  while (left > 0 && mask[row + left - 1]) left--;
  while (right < width - 1 && mask[row + right + 1]) right++;
  const roomEachSide = Math.min(centre - left, right - centre);

  const wanted = radius * RING_BAIL_FLARE;
  const base = Math.max(radius, Math.min(wanted, roomEachSide * RING_BAIL_INSET));

  for (let y = top; y <= bottom; y++) {
    const t = (y - top) / (bottom - top);
    const half = radius * RING_BAIL_NECK + (base - radius * RING_BAIL_NECK) * t;
    const from = Math.max(0, Math.round(cx - half));
    const to = Math.min(width - 1, Math.round(cx + half));
    const start = y * width;
    for (let x = from; x <= to; x++) mask[start + x] = 1;
  }
}

/**
 * `sealEdges` is for artwork the frame cuts off — a chest-up portrait ending
 * at the bottom row. A Face Pendant is a head with nothing cut off, and
 * sealing it put a straight wall down the side of the face and a flat base
 * under the chin: a block the shape of a neck in the cut line.
 */
export async function extractSilhouetteContour(sketchDataUrl: string, { sealEdges = true } = {}): Promise<SilhouetteContour> {
  const image = await decodeImage(sketchDataUrl);
  const naturalWidth = image.naturalWidth;
  const naturalHeight = image.naturalHeight;
  if (!naturalWidth || !naturalHeight) {
    throw new Error('We couldn\'t read this sketch.');
  }
  const { width: analysisWidth, height: analysisHeight } = analysisSize(naturalWidth, naturalHeight);

  const canvas = document.createElement('canvas');
  canvas.width = analysisWidth;
  canvas.height = analysisHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas is not available in this browser.');
  ctx.drawImage(image, 0, 0, analysisWidth, analysisHeight);
  const { data } = ctx.getImageData(0, 0, analysisWidth, analysisHeight);
  return contourFromPixels(data, analysisWidth, analysisHeight, naturalWidth, naturalHeight, { sealEdges });
}

/** The size the sketch is scaled to before it is traced: at most 900 px on its longer side. */
export function analysisSize(naturalWidth: number, naturalHeight: number): { width: number; height: number } {
  const downscale = Math.min(1, MAX_ANALYSIS_DIM / Math.max(naturalWidth, naturalHeight));
  return { width: Math.max(1, Math.round(naturalWidth * downscale)), height: Math.max(1, Math.round(naturalHeight * downscale)) };
}

/**
 * The same cut line from the sketch's RGBA pixels at `analysisSize`, so the
 * server can trace it too (lib/production-files.ts, for a shop order) with
 * the very same steps the browser runs.
 */
export function contourFromPixels(
  data: Uint8Array | Uint8ClampedArray,
  analysisWidth: number,
  analysisHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  { sealEdges = true } = {},
): SilhouetteContour {
  let mask: Uint8Array = new Uint8Array(analysisWidth * analysisHeight);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    mask[p] = data[i + 3] >= ALPHA_THRESHOLD ? 1 : 0;
  }

  const largerAnalysisDim = Math.max(analysisWidth, analysisHeight);
  const bridgeRadius = Math.max(3, Math.round(largerAnalysisDim * 0.015));

  // Everything past the bridge step needs room outside the sketch's own
  // frame: the cut margin grows past every edge and the ring sits above the
  // top. The canvas is padded and the offset kept, so points still map back
  // into the sketch's own local space below.
  const largerDim = Math.max(analysisWidth, analysisHeight);
  const marginRadius = Math.max(3, Math.round(largerDim * CUT_MARGIN_FRACTION));
  const smoothingRadius = Math.round(largerDim * SMOOTHING_CLOSE_FRACTION);
  // Room for every growth step below, including the ring above the top — a
  // close that touches the canvas edge would leave a flat artefact there.
  const ringEstimate = Math.ceil((analysisWidth + marginRadius * 2) * RING_OUTER_FRACTION_OF_WIDTH);
  const pad = marginRadius + smoothingRadius * 2 + ringEstimate * 3;
  const paddedWidth = analysisWidth + pad * 2;
  const paddedHeight = analysisHeight + pad * 2;

  if (sealEdges) {
    mask = roundDilate(mask, analysisWidth, analysisHeight, bridgeRadius);
    mask = sealBorderGaps(mask, analysisWidth, analysisHeight, bridgeRadius);
    mask = fillHoles(mask, analysisWidth, analysisHeight);
    mask = roundErode(mask, analysisWidth, analysisHeight, Math.max(0, bridgeRadius - 1));
    mask = largestComponentMask(mask, analysisWidth, analysisHeight);
    mask = padMask(mask, analysisWidth, analysisHeight, pad);
  } else {
    // Padded first. The sketch is trimmed tight to its ink, so a chin sits
    // on the bottom row; bridged inside the frame, the grow-and-shrink was
    // cut off by that edge and the chin came out squared off in the cut line.
    mask = padMask(mask, analysisWidth, analysisHeight, pad);
    // Filled as a solid shape, not by flooding from outside. A head's
    // outline is often open — a child's cheek drawn with light shading and
    // no line — and the flood ran in through the gap and carved a notch from
    // the cheek to the nose; the drawing is painted inside the cut line, so
    // her mouth and nose vanished. Strays go first, so they cannot stretch it.
    mask = roundDilate(mask, paddedWidth, paddedHeight, bridgeRadius);
    mask = largestComponentMask(mask, paddedWidth, paddedHeight);
    mask = fillSpans(mask, paddedWidth, paddedHeight);
    mask = roundErode(mask, paddedWidth, paddedHeight, Math.max(0, bridgeRadius - 1));
    mask = largestComponentMask(mask, paddedWidth, paddedHeight);
  }

  // A true round offset (Euclidean distance <= margin), not a box filter —
  // see lib/distance-transform.ts for why that matters at every corner.
  mask = roundDilate(mask, paddedWidth, paddedHeight, marginRadius);
  mask = roundClose(mask, paddedWidth, paddedHeight, smoothingRadius);
  mask = largestComponentMask(mask, paddedWidth, paddedHeight);

  const box = boundingBoxOf(mask, paddedWidth, paddedHeight);
  if (!box) {
    throw new Error('We couldn\'t find a clear outline in this sketch.');
  }
  // The body alone, before the ring is joined to it: a frame pendant stands
  // the portrait inside a frame with a tab of its own (lib/frame-cut.ts).
  const body = maskToSmoothContour(mask, paddedWidth, paddedHeight, {
    epsilonFraction: TRACE_EPSILON_FRACTION,
    smoothingIterations: TRACE_SMOOTHING_ITERATIONS,
  });

  // The ring sits at the top centre of the piece and must be ATTACHED ON
  // BOTH SIDES. The outline's top is measured separately under the left and
  // right halves of the ring's footprint — with two heads of different
  // height (or a single head's sloping hair) those differ, and a ring hung
  // off just the higher one would touch it at a point and float over the
  // other side. The ring sinks until its bottom is below the LOWER of the
  // two tops, capped so it never disappears into the higher one.
  const ringOuter = Math.max(6, Math.round((box.maxX - box.minX + 1) * RING_OUTER_FRACTION_OF_WIDTH));
  const centreX = (box.minX + box.maxX + 1) / 2;
  const sides = (x: number) => {
    const left = topOfBand(mask, paddedWidth, paddedHeight, x - ringOuter, x - ringOuter * 0.2);
    const right = topOfBand(mask, paddedWidth, paddedHeight, x + ringOuter * 0.2, x + ringOuter);
    return left === null || right === null ? null : { lower: Math.max(left, right), higher: Math.min(left, right) };
  };

  // Where to hang it: the piece's own high ground, pulled back towards the
  // centre. Both sides of the ring's footprint must have outline under them,
  // so it is still attached on either side wherever it ends up.
  let ringCx = centreX;
  let attach = sides(centreX);
  let bestScore = attach ? attach.lower + RING_CENTRE_PULL * 0 : Infinity;
  const step = Math.max(2, Math.round(ringOuter / 3));
  for (let x = box.minX + ringOuter; x <= box.maxX - ringOuter; x += step) {
    const candidate = sides(x);
    if (!candidate) continue;
    const score = candidate.lower + RING_CENTRE_PULL * Math.abs(x - centreX);
    if (score < bestScore) {
      bestScore = score;
      ringCx = x;
      attach = candidate;
    }
  }

  const lowerTop = attach ? attach.lower : box.minY;
  const higherTop = attach ? attach.higher : box.minY;
  let ringCy = lowerTop + ringOuter * RING_ATTACH_DEPTH_RATIO - ringOuter;
  // Cap the sink. This was a Math.max, which is the opposite: it forced the
  // ring at least that deep instead of stopping it there, so on a piece with
  // a deep notch the ring sank until it was swallowed by the body, leaving
  // only its hole showing in the middle of the artwork.
  ringCy = Math.min(ringCy, higherTop + ringOuter * RING_MAX_SINK_RATIO - ringOuter);

  // Union the ring into the piece and fillet both joins, so the traced cut
  // path flows from the outline into the ring on either side as one curve;
  // the hole is the only separate cut.
  stampDisc(mask, paddedWidth, paddedHeight, ringCx, ringCy, ringOuter);
  stampBail(mask, paddedWidth, paddedHeight, ringCx, ringCy, ringOuter, lowerTop + ringOuter * RING_ATTACH_DEPTH_RATIO);
  mask = roundClose(mask, paddedWidth, paddedHeight, Math.round(ringOuter * RING_FILLET_RATIO));
  mask = largestComponentMask(mask, paddedWidth, paddedHeight);

  const smoothed = maskToSmoothContour(mask, paddedWidth, paddedHeight, {
    epsilonFraction: TRACE_EPSILON_FRACTION,
    smoothingIterations: TRACE_SMOOTHING_ITERATIONS,
  });
  if (!smoothed) {
    throw new Error('We couldn\'t find a clear outline in this sketch.');
  }

  const scaleX = naturalWidth / analysisWidth;
  const scaleY = naturalHeight / analysisHeight;
  const toLocal = (p: Point): Point => ({
    x: (p.x - pad) * scaleX - naturalWidth / 2,
    y: (p.y - pad) * scaleY - naturalHeight / 2,
  });

  return {
    points: smoothed.map(toLocal),
    rings: [],
    holes: [circlePoints(ringCx, ringCy, ringOuter * RING_HOLE_RATIO, RING_SEGMENTS).map(toLocal)],
    ...(body ? { body: body.map(toLocal) } : {}),
    imageWidth: naturalWidth,
    imageHeight: naturalHeight,
  };
}
