/**
 * POST /api/export-laser
 *
 * Turns the already-generated masterSketch into manufacturing files: a DXF,
 * a Rhino 3DM and an SVG, plus a transparent PNG — see the big comment in
 * lib/laser-export.ts for the full pipeline. Vectorizing (potrace) and
 * rasterizing (sharp) both need Node.
 *
 * Three things are done to the artwork here (lib/production-files.ts, which
 * an order's files go through too). The fine shading
 * on the skin of faces is taken out (lib/face-clean.ts), because it engraves
 * as dark patches wherever a face is in shadow; eyes, eyebrows, nose, mouth,
 * beards and outlines are kept. The shading packed round the eyes, which
 * that step cannot tell from the eye, is taken out by a rule of its own
 * (lib/eye-clean.ts). And the hatching everywhere else is thinned
 * (lib/hatch-thin.ts), because at the size of a pendant close strokes run
 * together into solid black. The sketch on screen and the product photo are
 * untouched. The first step looks at the drawing with a text model to find
 * the faces; nothing is redrawn.
 *
 * For Silhouette Cut designs, the traced outline (`contour`) is computed
 * once, client-side, by lib/edge-cut-contour.ts and sent here as plain data
 * rather than recomputed. (An order's files trace it on the server with that
 * very same code, lib/edge-cut-contour.ts: never a second implementation,
 * the drift this app has already been burned by once.)
 */

import { after } from 'next/server';
import { orderFolder } from '@/lib/archive';
import { parseDesignRequest } from '@/lib/design-request';
import { keepFiles, makeProductionFiles } from '@/lib/production-files';
import { makerOf } from '@/lib/signed-in';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function fail(message: string, status: number): Response {
  return Response.json({ success: false, error: message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const maker = await makerOf(request);
  if (maker instanceof Response) return maker;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail('Something went wrong. Please try again.', 400);
  }

  const parsed = parseDesignRequest(body);
  if (!parsed.ok) return fail(parsed.error, 400);

  const widthMmRaw = (body as Record<string, unknown>).widthMm;
  const widthMm = typeof widthMmRaw === 'number' && widthMmRaw > 0 && widthMmRaw <= 200 ? widthMmRaw : undefined;

  try {
    const made = await makeProductionFiles(parsed.value, widthMm);
    // Kept in the cloud with the rest of the order (lib/production-files.ts),
    // once the files have gone back. The download used to wait on this, and
    // a slow upload held ten megabytes of finished files for minutes.
    const folder = orderFolder(parsed.value.sketch);
    after(() => keepFiles(folder, made, parsed.value.designType, { userId: maker.id, phone: null }));
    const { threeDm, ...result } = made.result;
    // Streamed: Vercel refuses a reply over 4.5 MB unless it is streamed, and
    // the files for a detailed design are bigger than that.
    const json = new TextEncoder().encode(JSON.stringify({ success: true, ...result, threeDmBase64: Buffer.from(threeDm).toString('base64') }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < json.length; at += 1 << 16) controller.enqueue(json.subarray(at, at + (1 << 16)));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('[export-laser]', error instanceof Error ? error.message : error);
    return fail('We couldn\'t prepare the files. Please try again.', 502);
  }
}
