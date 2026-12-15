/**
 * The production files of a design — DXF, Rhino 3DM, SVG and the engraving
 * PNG — made, zipped and kept in the design's folder. One path for both
 * ways they are made:
 *
 * - the team's tool, from the design on screen (app/api/export-laser);
 * - an order, once it is confirmed (app/api/shopify/orders-create), or the
 *   admin panel's "Make production files", from the design as saved: its
 *   sketch from the store, laid out on the pendant the customer bought just
 *   as the shop showed it (components/try/pipeline.ts), with the cut line
 *   traced here by the same steps the browser runs (lib/edge-cut-contour.ts).
 *
 * Kept as production-files.zip (everything), and the .dxf and the .3dm each
 * on their own, named by the design's ID, so the workshop can load the DXF
 * into the laser software, or open the 3DM in Rhino, straight away.
 */

import { get } from '@vercel/blob';
import { neon } from '@neondatabase/serverless';
import sharp from 'sharp';
import { archive, zip } from './archive';
import { costSoFar, withCostLog } from './cost';
import type { DesignRequest } from './design-request';
import { designRef } from './design-ref';
import { analysisSize, contourFromPixels } from './edge-cut-contour';
import { clearRoundEyes } from './eye-clean';
import { cleanFaceShading } from './face-clean';
import { thinHatching } from './hatch-thin';
import { buildLaserExportAssets, type LaserExportResult } from './laser-export';
import { PENDANT_CATEGORIES, isCategoryId, type CategoryId } from './pendant-categories';
import { DEFAULT_TRANSFORM, PENDANT_SHAPES } from './pendant-shapes';
import { metalOf, SHOP_PRODUCTS, type ShopProduct } from './shop-products';
import { trackEvent } from './tracking';

if (typeof window !== 'undefined') {
  throw new Error('lib/production-files.ts was imported into a browser bundle. This module is server-only.');
}

/**
 * The sketch (a data URL) made ready to engrave: the fine shading on faces
 * taken out, then the round-eye shading and the rest of the hatching thinned
 * (see app/api/export-laser for why). The sketch as it is if that fails.
 */
async function readyToEngrave(sketch: string): Promise<string> {
  try {
    const { sketch: cleaned, faces } = await cleanFaceShading(Buffer.from(sketch.slice(sketch.indexOf(',') + 1), 'base64'));
    // The rest only when the faces are known: their features are kept off.
    const thinned = faces ? await thinHatching(await clearRoundEyes(cleaned, faces), faces) : cleaned;
    return `data:image/png;base64,${thinned.toString('base64')}`;
  } catch (error) {
    console.error('[production-files] shading left as drawn:', error instanceof Error ? error.message : error);
    return sketch;
  }
}

export interface Made {
  result: LaserExportResult;
  /** The zip's path in the store, null if it could not be saved. */
  zipFile: string | null;
  dxfFile: string | null;
  threeDmFile: string | null;
  costUsd: number;
}

/** Makes the files for `design`; `keepFiles` saves them. */
export async function makeProductionFiles(design: DesignRequest, widthMm?: number): Promise<{ result: LaserExportResult; costUsd: number }> {
  let costUsd = 0;
  const sketch = await withCostLog('production files', async () => {
    const cleaned = await readyToEngrave(design.sketch);
    costUsd = costSoFar();
    return cleaned;
  });
  const result = await buildLaserExportAssets({ ...design, sketch, widthMm });
  return { result, costUsd };
}

/** Saves a set of files in the design's folder, and writes it in the ledger. */
export async function keepFiles(
  folder: string,
  made: { result: LaserExportResult; costUsd: number },
  detail: string,
  who: { userId: string | null; phone: string | null },
): Promise<Made> {
  const { result } = made;
  const ref = designRef(folder) || 'pendant';
  const [zipFile, dxfFile, threeDmFile] = await Promise.all([
    // As bytes: `archive` reads a string as a data URL.
    archive(folder, `${ref}.dxf`, Buffer.from(result.dxf, 'utf8'), 'application/dxf', { latestOnly: true }),
    archive(
      folder,
      'production-files.zip',
      zip([
        { name: `${ref}.dxf`, data: Buffer.from(result.dxf, 'utf8') },
        { name: `${ref}.3dm`, data: result.threeDm },
        { name: `${ref}.svg`, data: Buffer.from(result.svg, 'utf8') },
        { name: `${ref}-engraving.png`, data: Buffer.from(result.pngDataUrl.slice(result.pngDataUrl.indexOf(',') + 1), 'base64') },
      ]),
      'application/zip',
      { latestOnly: true },
    ),
    archive(folder, `${ref}.3dm`, result.threeDm, 'application/octet-stream', { latestOnly: true }),
  ]);
  await trackEvent({ kind: 'production_files', folder, detail, costUsd: made.costUsd, file: zipFile, ...who });
  return { ...made, zipFile, dxfFile, threeDmFile };
}

/**
 * Which pendant a design was bought as. The design knows its style; a bar
 * and an octagon share theirs with another product, so the order line's
 * title tells those apart.
 */
export function productFor(category: CategoryId, title: string | null): ShopProduct {
  const t = (title ?? '').toLowerCase();
  if (t.includes('bar')) return SHOP_PRODUCTS['bar-pendant'];
  if (t.includes('octag')) return SHOP_PRODUCTS['octaganol-shape-pendant'];
  return Object.values(SHOP_PRODUCTS).find((p) => p.category === category) ?? { category, designType: 'edge-cut', shape: 'round' };
}

/** The cut line of a sketch (a PNG), traced here as the browser would. */
async function contourOf(png: Buffer, sealEdges: boolean) {
  const { width = 0, height = 0 } = await sharp(png).metadata();
  if (!width || !height) throw new Error('The sketch could not be read.');
  const size = analysisSize(width, height);
  const pixels = await sharp(png).ensureAlpha().resize(size.width, size.height, { fit: 'fill' }).raw().toBuffer();
  return contourFromPixels(pixels, size.width, size.height, width, height, { sealEdges });
}

export type FromOrder =
  | { ok: true; made: Made; ref: string }
  | { ok: false; reason: string };

type SavedDesign = { ok: true; design: DesignRequest; folder: string; phone: string | null; detail: string } | { ok: false; reason: string };

/**
 * A saved design (`job`) laid out as it was ordered: its drawing from the
 * store, on the pendant `title` names, in the metal `variant` names (the
 * order line's), placed as the shop showed it.
 */
export async function savedDesign(job: string, title: string | null, variant: string | null): Promise<SavedDesign> {
  if (!process.env.DATABASE_URL) return { ok: false, reason: 'The database is not set up.' };
  const sql = neon(process.env.DATABASE_URL);
  const [g] = await sql`select category, folder, phone, status from generations where id = ${job}`;
  if (!g) return { ok: false, reason: 'No design has this ID.' };
  if (!g.folder || g.status === 'photo_only') return { ok: false, reason: 'This design has no drawing yet. Make it from the uploaded photo first.' };
  const [s] = await sql`select file from events where kind = 'sketch_done' and file is not null and right(folder, 10) = right(${g.folder}, 10) order by id desc limit 1`;
  if (!s) return { ok: false, reason: 'The drawing of this design was not saved.' };
  const blob = await get(s.file, { access: 'private' }).catch(() => null);
  if (!blob || blob.statusCode !== 200) return { ok: false, reason: 'The drawing of this design could not be read.' };
  const png = Buffer.from(await new Response(blob.stream).arrayBuffer());

  const category: CategoryId = isCategoryId(g.category) ? g.category : 'face';
  const product = productFor(category, title);
  const needsOutline = product.designType === 'edge-cut' || Boolean(PENDANT_SHAPES[product.shape].frame);
  const contour = needsOutline ? await contourOf(png, product.category !== 'face') : null;
  const metal = metalOf(variant);
  return {
    ok: true,
    folder: g.folder,
    phone: g.phone ?? null,
    detail: `${product.designType} · ${metal} · ordered`,
    design: {
      sketch: `data:image/png;base64,${png.toString('base64')}`,
      shape: product.shape,
      material: metal,
      transform: DEFAULT_TRANSFORM,
      engravingArea: PENDANT_CATEGORIES[product.category].engravingArea,
      designType: product.designType,
      contour,
      rimColor: 'none',
      category: product.category,
    },
  };
}

/** The production files of an ordered design, made and kept with it. */
export async function productionFilesForJob(
  job: string,
  { title = null, variant = null, userId = null }: { title?: string | null; variant?: string | null; userId?: string | null } = {},
): Promise<FromOrder> {
  const saved = await savedDesign(job, title, variant);
  if (!saved.ok) return saved;
  const made = await keepFiles(saved.folder, await makeProductionFiles(saved.design), saved.detail, { userId, phone: saved.phone });
  return { ok: true, made, ref: designRef(saved.folder) };
}
