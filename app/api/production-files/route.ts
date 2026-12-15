/**
 * POST { job } — makes a saved design's production files again (DXF, Rhino
 * 3DM, SVG, PNG), as an order does when it comes in (lib/production-files.ts):
 * for the admin panel's design page, when that failed or the design was
 * ordered before it was done automatically. Laid out as the order bought it,
 * if there is one, else as the shop shows the design. Team logins only.
 */

import { neon } from '@neondatabase/serverless';
import { productionFilesForJob } from '@/lib/production-files';
import { makerOf } from '@/lib/signed-in';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;

const JOB_NAME = /^batches\/[A-Za-z0-9_-]{1,128}$/;

export async function POST(request: Request): Promise<Response> {
  const maker = await makerOf(request);
  if (maker instanceof Response) return maker;
  const body = (await request.json().catch(() => null)) as { job?: unknown } | null;
  const job = typeof body?.job === 'string' ? body.job : '';
  if (!JOB_NAME.test(job)) return Response.json({ success: false, error: 'No design has this ID.' }, { status: 400 });
  if (!process.env.DATABASE_URL) return Response.json({ success: false, error: 'The database is not set up.' }, { status: 503 });

  const [line] = await neon(process.env.DATABASE_URL)`select product, variant from orders where generation_id = ${job} order by created_at desc limit 1`;
  try {
    const made = await productionFilesForJob(job, { title: line?.product ?? null, variant: line?.variant ?? null, userId: maker.id });
    if (!made.ok) return Response.json({ success: false, error: made.reason }, { status: 422 });
    if (!made.made.zipFile) return Response.json({ success: false, error: 'The files were made but could not be saved. Please try again.' }, { status: 502 });
    return Response.json({ success: true, zip: made.made.zipFile, dxf: made.made.dxfFile, threeDm: made.made.threeDmFile, ref: made.ref });
  } catch (error) {
    console.error('[production-files]', job, error instanceof Error ? error.message : error);
    return Response.json({ success: false, error: 'We couldn\'t make the files. Please try again.' }, { status: 502 });
  }
}
