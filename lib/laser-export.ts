/**
 * Manufacturing export assets: DXF, SVG and a transparent PNG.
 *
 * This is Operation 2 territory — deterministic geometry and raster
 * processing on the existing `masterSketch`, never a new AI call. It runs
 * once per "Prepare files" click, on demand, using exactly the shape +
 * transform the customer is currently looking at in the live preview.
 *
 * The DXF is the cut layout as vectors in millimetres, Y-up, which is what
 * the workshop's laser software reads: the CUT perimeter as closed outlines,
 * and the ENGRAVE artwork as fine single lines, each followed once
 * (lib/etch-lines.ts). The SVG and PNG keep the artwork as filled shapes, the
 * way it looks on screen. The artwork goes in as it is handed to
 * this module; the one alteration made for production, taking the fine
 * shading off faces, happens before it gets here (lib/face-clean.ts, called
 * from the route). The Rhino .3dm carries the very same polylines on the
 * same layers (lib/rhino-export.ts), so the two files can never disagree.
 *
 * PIPELINE
 * ========
 *   masterSketch (transparent PNG)
 *        |
 *        v
 *   resize/rotate the sketch with sharp's own raster ops (not SVG — see the
 *   note on `renderTransformedArtwork` below), composite onto a blank
 *   transparent canvas at the computed position, then multiply its alpha by
 *   a rasterized shape mask                                            [A]
 *        |
 *        v
 *   [A] IS the transparent PNG deliverable, already at high resolution
 *   (deliverable 3: PNG, no background)
 *        |
 *        v
 *   flatten onto white, run potrace ------------------> traced <path> of the engraving's ink
 *        |
 *        v
 *   compose final SVG: shape outline (original path, exact arcs)
 *                    + traced engraving path                          (deliverable 1: SVG)
 *        |
 *        v
 *   the ink of [A] as single lines (lib/etch-lines.ts) and the cut as
 *   closed outlines, in real-world millimetres and the order a laser
 *   should run them (lib/laser-outlines.ts): engraving first, cut last  (deliverable 2: DXF)
 *   the same lines as Rhino curves on CUT/ENGRAVE layers           (deliverable 4: 3DM)
 */

import sharp from 'sharp';
import { trace as potraceTrace, type PotraceOptions } from 'potrace';
import { buildDxf, type DxfPolylineSpec } from './dxf-writer';
import { etchLines } from './etch-lines';
import { laserOutlines, orderForTravel, windByNesting } from './laser-outlines';
import { PENDANT_MATERIALS, type MaterialId } from './materials';
import {
  placeArtwork,
  resolvePendantGeometry,
  signedArea,
  type DesignType,
  type PendantGeometry,
  type SilhouetteContour,
} from './pendant-geometry';
import { PENDANT_VIEWBOX, type PendantTransform, type ShapeId } from './pendant-shapes';
import { buildRhino3dm } from './rhino-export';
import { flattenPath, type Point } from './svg-path-flatten';

if (typeof window !== 'undefined') {
  throw new Error('lib/laser-export.ts was imported into a browser bundle. This module is server-only.');
}

/**
 * Raster pixels per viewBox unit when rendering for tracing and PNG export.
 * At 10 the whole pendant was traced at 1000 px, and the fine hatching of
 * the inked artwork merged: hair and beards engraved as solid black slabs,
 * eye sockets as blots. At 25 the same drawing reaches the file intact.
 */
export const RASTER_SCALE = 25;
/** Default physical width of the exported pendant, in millimeters. */
const DEFAULT_WIDTH_MM = 25;

// What the laser is given, in millimetres. A laser's spot is 0.03 to 0.05 mm
// across on a fibre machine, which is what gold and silver are etched with.
// These are the numbers to turn if a workshop's machine wants a coarser or
// finer file.
/** The furthest a line may sit from where it was drawn. */
const CURVE_TOLERANCE_MM = 0.002;
/** The cut line is only tidied: repeated points and the middle of a dead-straight run. */
const CUT_SIMPLIFY_MM = 0.0005;
/** Ink wider than this is shaded with fine lines; anything finer is a stroke and becomes one line. */
const SOLID_WIDTH_MM = 0.1;
/** Two strokes side by side are never closer than this: a spot's width of burn and as much bare metal between. */
const LINE_SPACING_MM = 0.06;
/** Strokes with less white than this between them (hair, a beard) are shaded as one. */
const CROWDED_MM = 0.04;
/**
 * The lines of shading are this far apart: wider than a 0.05 mm spot, so that
 * each one stays a line of its own. At 0.045 hair closed into a solid patch.
 */
const SHADING_SPACING_MM = 0.065;
/** A line shorter than this is a stop, a dot and a start, and is left out. */
const MIN_LINE_MM = 0.06;

/**
 * Darker than this is ink. The midpoint: at 180 every light-grey anti-aliased
 * gap between two hatch lines counted as ink and the hatching filled in solid.
 */
const INK_THRESHOLD = 128;

const POTRACE_OPTIONS: PotraceOptions = {
  blackOnWhite: true,
  turdSize: 4,
  optCurve: true,
  threshold: INK_THRESHOLD,
};

function decodeDataUrl(dataUrl: string): { buffer: Buffer; mimeType: string } {
  const match = /^data:([\w/+.-]+);base64,(.+)$/.exec(dataUrl);
  if (!match) throw new Error('Expected a base64 data: URL.');
  return { buffer: Buffer.from(match[2], 'base64'), mimeType: match[1] };
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

/**
 * Rasterize the shape's silhouette alone — no embedded image, just a filled
 * vector path — to a single-channel coverage mask (white = keep). Kept
 * deliberately separate from `renderTransformedArtwork`: see the long comment
 * there for why the two are not combined into one `<clipPath>` + `<image>`
 * SVG the way an earlier version of this file did.
 */
async function rasterizeShapeMask(shapePath: string, width: number, height: number): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${PENDANT_VIEWBOX.width} ${PENDANT_VIEWBOX.height}">
  <path d="${escapeAttr(shapePath)}" fill="#ffffff"/>
</svg>`;
  return sharp(Buffer.from(svg)).resize(width, height).toColourspace('b-w').raw().toBuffer();
}

/**
 * Place the sketch at its computed position/size/rotation and clip it to the
 * shape, entirely in sharp's raster pipeline — no SVG `<image href="data:...">`
 * embedding anywhere in this function.
 *
 * An earlier version did the placement by embedding the sketch as an
 * `<image>` inside an SVG `<g transform="translate(...) scale(...)">`, and it
 * had a real, reproducible bug: for a `masterSketch` reconstructed from a raw
 * pixel buffer (exactly what `lib/image-processing.ts` produces) — as opposed
 * to a PNG encoded directly from an SVG render — librsvg would silently
 * ignore the nested `scale()`/`translate()` and draw the image at native
 * size, uncropped, ignoring the shape clip entirely. A raw-buffer PNG and an
 * SVG-encoded PNG evidently don't carry identical density/metadata, and
 * `<image>` embedding leans on that in a way this app has no business
 * depending on. Doing the resize/rotate/position with sharp's own pixel
 * operations — which this codebase already trusts and has verified precisely
 * — sidesteps the whole question. SVG is used only for the mask below, a
 * plain vector fill with no embedded raster, which never exhibited the bug.
 */
export async function renderTransformedArtwork(
  sketchDataUrl: string,
  geometry: PendantGeometry,
  transform: PendantTransform,
  /** Raster pixels per viewBox unit. The product photo passes a higher value so fine engraving stays legible. */
  rasterScale: number = RASTER_SCALE,
): Promise<{ png: Buffer; width: number; height: number }> {
  const { buffer } = decodeDataUrl(sketchDataUrl);
  const meta = await sharp(buffer).metadata();
  const imageWidth = meta.width ?? 0;
  const imageHeight = meta.height ?? 0;
  if (!imageWidth || !imageHeight) {
    throw new Error('Could not read the master sketch dimensions.');
  }

  const { cx, cy, scale } = placeArtwork(geometry, imageWidth, imageHeight, transform);

  const canvasWidth = Math.round(PENDANT_VIEWBOX.width * rasterScale);
  const canvasHeight = Math.round(PENDANT_VIEWBOX.height * rasterScale);

  // Resize to the exact target pixel size implied by the fit scale, in
  // canvas (raster) pixels.
  const targetWidth = Math.max(1, Math.round(imageWidth * scale * rasterScale));
  const targetHeight = Math.max(1, Math.round(imageHeight * scale * rasterScale));

  let artwork = sharp(buffer).resize(targetWidth, targetHeight, { fit: 'fill' });
  if (transform.rotation % 360 !== 0) {
    // sharp rotates around the image's own center and grows the canvas to
    // fit the rotated bounding box — exactly the semantics needed here, and
    // why the composite position below is computed *after* this step, from
    // whatever the rotated buffer's own dimensions turn out to be.
    artwork = artwork.rotate(transform.rotation, { background: { r: 0, g: 0, b: 0, alpha: 0 } });
  }
  let artworkBuffer = await artwork.png().toBuffer();
  const artworkMeta = await sharp(artworkBuffer).metadata();
  let artworkWidth = artworkMeta.width ?? targetWidth;
  let artworkHeight = artworkMeta.height ?? targetHeight;

  let left = Math.round(cx * rasterScale - artworkWidth / 2);
  let top = Math.round(cy * rasterScale - artworkHeight / 2);

  // "Cover" fit means the artwork is *meant* to overflow its target box —
  // the outer shape is what's supposed to crop that overflow. But for a
  // generous engraving area combined with a strongly elongated photo, the
  // overflow can exceed the *entire* canvas, and sharp's composite refuses
  // an overlay larger than its base rather than clipping it. So the crop
  // that would otherwise happen implicitly has to happen explicitly here:
  // extract just the region of the artwork that actually falls within the
  // canvas before handing it to composite.
  const visibleLeft = Math.max(0, -left);
  const visibleTop = Math.max(0, -top);
  const visibleWidth = Math.min(artworkWidth - visibleLeft, canvasWidth - Math.max(left, 0));
  const visibleHeight = Math.min(artworkHeight - visibleTop, canvasHeight - Math.max(top, 0));

  if (visibleWidth <= 0 || visibleHeight <= 0) {
    // The customer has panned the artwork entirely out of view. Not an
    // error — the resulting export is legitimately just an empty pendant.
    artworkBuffer = await sharp({
      create: { width: 1, height: 1, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    artworkWidth = 1;
    artworkHeight = 1;
    left = 0;
    top = 0;
  } else if (visibleWidth < artworkWidth || visibleHeight < artworkHeight) {
    artworkBuffer = await sharp(artworkBuffer)
      .extract({ left: visibleLeft, top: visibleTop, width: visibleWidth, height: visibleHeight })
      .png()
      .toBuffer();
    left = Math.max(left, 0);
    top = Math.max(top, 0);
  }

  const placed = await sharp({
    create: { width: canvasWidth, height: canvasHeight, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: artworkBuffer, left, top }])
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Multiply alpha by the shape mask: this is the actual clip. Nothing here
  // depends on SVG image embedding, so the bug above cannot recur.
  const mask = await rasterizeShapeMask(geometry.outerPath, canvasWidth, canvasHeight);
  const pixels = placed.data;
  const channels = placed.info.channels;
  for (let i = 0, m = 0; i < pixels.length; i += channels, m++) {
    pixels[i + 3] = Math.round((pixels[i + 3] * mask[m]) / 255);
  }

  const png = await sharp(pixels, { raw: { width: canvasWidth, height: canvasHeight, channels } })
    .png({ compressionLevel: 9 })
    .toBuffer();

  return { png, width: canvasWidth, height: canvasHeight };
}

/**
 * Trace the (white-flattened) engraving raster into a vector `<path>`.
 *
 * Potrace marks white islands inside ink — a face ringed by hair, the white
 * of an eye, a gap between curls — as holes that only exist under
 * fill-rule="evenodd", which it puts on its own <path> tag. Only `d` is kept
 * here, so whoever draws the path MUST set evenodd again: under SVG's default
 * rule every such hole was filled, and a woman's whole face engraved as a
 * solid black head.
 */
function tracePath(png: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    potraceTrace(png, POTRACE_OPTIONS, (error, _svg, instance) => {
      if (error) {
        reject(error);
        return;
      }
      try {
        const pathTag = instance.getPathTag('#000000');
        const match = /\sd="([^"]*)"/.exec(pathTag);
        resolve(match ? match[1] : '');
      } catch (innerError) {
        reject(innerError instanceof Error ? innerError : new Error(String(innerError)));
      }
    });
  });
}

export interface LaserExportInput {
  /** The masterSketch data URL — the one and only AI output, unchanged. */
  sketch: string;
  shape: ShapeId;
  material: MaterialId;
  transform: PendantTransform;
  /** The category's or shape's own engraving box — same value the client used to build its preview. */
  engravingArea: { x: number; y: number; width: number; height: number };
  designType: DesignType;
  /** The traced silhouette, computed once client-side — required when `designType` is 'edge-cut'. */
  contour: SilhouetteContour | null;
  /** Physical width of the exported pendant outline, in millimeters. */
  widthMm?: number;
}

export interface LaserExportResult {
  svg: string;
  dxf: string;
  /** The Rhino 5 .3dm of the same curves, as raw bytes. */
  threeDm: Uint8Array;
  /** Transparent PNG of the same transformed, shape-clipped artwork, as a data URL. */
  pngDataUrl: string;
  widthMm: number;
  heightMm: number;
}

export async function buildLaserExportAssets(input: LaserExportInput): Promise<LaserExportResult> {
  const geometry = resolvePendantGeometry({
    designType: input.designType,
    shape: input.shape,
    engravingArea: input.engravingArea,
    contour: input.contour,
    transform: input.transform,
  });
  const widthMm = input.widthMm ?? DEFAULT_WIDTH_MM;
  const mmPerUnit = widthMm / PENDANT_VIEWBOX.width;
  const heightMm = PENDANT_VIEWBOX.height * mmPerUnit;

  const { png: artworkPng } = await renderTransformedArtwork(input.sketch, geometry, input.transform);

  const pngDataUrl = `data:image/png;base64,${artworkPng.toString('base64')}`;

  // Potrace needs a flat background to threshold against — the direct PNG
  // deliverable above stays transparent, this flattened copy exists only to
  // feed the tracer.
  const forTracing = await sharp(artworkPng).flatten({ background: '#ffffff' }).png().toBuffer();
  const tracedD = await tracePath(forTracing);

  // Bring the traced path from raster-pixel space back into viewBox units so
  // it lines up with the shape outline, which is natively defined there.
  const unitsPerRasterPx = 1 / RASTER_SCALE;

  const materialLabel = PENDANT_MATERIALS[input.material].label;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<!-- Custom Pendant Design: ${escapeAttr(geometry.label)} (${escapeAttr(materialLabel)})
     Made from the sketch and traced to vectors;
     see lib/laser-export.ts. Sized to ${widthMm}mm wide; rescale freely in
     your laser software. -->
<svg xmlns="http://www.w3.org/2000/svg" width="${widthMm}mm" height="${heightMm.toFixed(3)}mm" viewBox="0 0 ${PENDANT_VIEWBOX.width} ${PENDANT_VIEWBOX.height}">
  <g id="cut" fill="none" stroke="#ff0000" stroke-width="0.3">
    <path d="${escapeAttr(geometry.outerPath)}"/>
  </g>
  <g id="engrave" fill="#000000" stroke="none" transform="scale(${unitsPerRasterPx})">
    <path d="${tracedD}" fill-rule="evenodd"/>
  </g>
</svg>`;

  // DXF and 3DM: everything reduced to plain lines, in millimetres. A
  // laser is given points, not curve mathematics, so each curve is cut into
  // as many straight pieces as keeps it within CURVE_TOLERANCE_MM.
  //
  // The viewBox (like every SVG) is Y-down; DXF, like every CAD format, is
  // Y-up. Flipping Y about the viewBox height here is what keeps the DXF the
  // same way up as the SVG and PNG from the same click — without it the cut
  // part comes out vertically mirrored (a heart with its point at the top).
  const scalePoint = (p: Point): Point => ({
    x: p.x * mmPerUnit,
    y: (PENDANT_VIEWBOX.height - p.y) * mmPerUnit,
  });

  // The cut line, smallest outline first: the hanging hole and a frame's
  // windows are cut while the plate is still held by the sheet, and the
  // outer edge, which frees the pendant, comes last.
  const cutOutlines = windByNesting(
    laserOutlines(
      flattenPath(geometry.outerPath, CURVE_TOLERANCE_MM / mmPerUnit).map((line) => line.map(scalePoint)),
      CUT_SIMPLIFY_MM,
    ),
  ).sort((a, b) => Math.abs(signedArea(a)) - Math.abs(signedArea(b)));

  // The engraving as single lines, each followed once (lib/etch-lines.ts).
  const { data: grey, info } = await sharp(forTracing).greyscale().raw().toBuffer({ resolveWithObject: true });
  const ink = new Uint8Array(info.width * info.height);
  for (let i = 0; i < ink.length; i++) ink[i] = grey[i * info.channels] < INK_THRESHOLD ? 1 : 0;
  const px = (mm: number) => (mm / mmPerUnit) * RASTER_SCALE;
  const engravingLines = orderForTravel(
    etchLines(ink, info.width, info.height, {
      solidWidth: px(SOLID_WIDTH_MM),
      spacing: px(LINE_SPACING_MM),
      crowded: px(CROWDED_MM),
      shading: px(SHADING_SPACING_MM),
      minLength: px(MIN_LINE_MM),
      tolerance: px(CURVE_TOLERANCE_MM),
    }).map(({ points, closed }) => ({
      points: points.map((p) => scalePoint({ x: p.x * unitsPerRasterPx, y: p.y * unitsPerRasterPx })),
      closed,
    })),
  );

  // Engraving before cutting: laser software that runs a file in the order
  // it is written must not free the pendant and then try to engrave it.
  const dxfPolylines: DxfPolylineSpec[] = [
    ...engravingLines.map((line) => ({ ...line, layer: 'ENGRAVE' as const })),
    ...cutOutlines.map((points) => ({ points, layer: 'CUT' as const, closed: true })),
  ];

  const dxf = buildDxf(dxfPolylines);
  const threeDm = await buildRhino3dm(dxfPolylines);

  return { svg, dxf, threeDm, pngDataUrl, widthMm, heightMm };
}
