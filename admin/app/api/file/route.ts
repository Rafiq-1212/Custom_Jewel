/**
 * GET /api/file?path=orders/... — one saved file from the private image
 * store, for a signed-in admin only. The store has no public links, so every
 * picture the panel shows comes through here.
 *
 * `&w=` (one of WIDTHS) returns a picture scaled down to that width: the
 * Generations list showed 50 sketches at full size, some 15 MB for a column
 * of thumbnails. Without it the file comes back exactly as saved.
 */

import { get } from '@vercel/blob';
import sharp from 'sharp';
import { headers } from 'next/headers';
import { canSee, toRole, toScreens, viewerOf } from '@/lib/access';
import { auth } from '@/lib/auth';
import { maySeeFile } from '@/lib/queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Only what the pendant tool saves: orders/<day>/<id>/<file>. */
const SAVED_FILE = /^orders\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{10}\/[A-Za-z0-9._-]{1,80}$/;
const WIDTHS = new Set([160, 480]);
const PICTURE = /\.(png|jpe?g|webp)$/;
/** The tool's own product pictures, saved under a fixed name and replaced as the design changes (app/api/product-preview): never kept stale. */
const REPLACED = /^product-(gold|silver)\.jpg$/;

export async function GET(request: Request): Promise<Response> {
  const session = await auth().api.getSession({ headers: await headers() });
  if (!session) return new Response('Sign in first.', { status: 401 });
  // Pictures and files are shown on Designs and the Dashboard; a login with neither does not get them.
  const user = session.user as typeof session.user & { role?: unknown; screens?: unknown; mustChangePassword?: unknown };
  const member = { role: toRole(user.role), screens: toScreens(user.screens) };
  if (user.mustChangePassword === true || !(canSee(member, 'designs') || canSee(member, 'overview'))) return new Response('Not allowed.', { status: 403 });

  const params = new URL(request.url).searchParams;
  const path = params.get('path') ?? '';
  if (!SAVED_FILE.test(path)) return new Response('Not found', { status: 404 });
  // Anyone but an owner: only their own designs and ordered ones (lib/access.ts).
  if (!(await maySeeFile(path, viewerOf({ id: user.id, role: member.role })))) return new Response('Not found', { status: 404 });
  const width = Number(params.get('w'));
  try {
    const file = await get(path, { access: 'private' });
    if (!file || file.statusCode !== 200) return new Response('Not found', { status: 404 });
    const name = path.slice(path.lastIndexOf('/') + 1);
    if (WIDTHS.has(width) && PICTURE.test(name)) {
      const bytes = Buffer.from(await new Response(file.stream).arrayBuffer());
      // WebP keeps a sketch's transparent background.
      const small = await sharp(bytes).resize({ width, withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
      const cache = REPLACED.test(name) ? 'private, no-cache' : 'private, max-age=86400';
      return new Response(new Uint8Array(small), { headers: { 'Content-Type': 'image/webp', 'Cache-Control': cache } });
    }
    // Production files are downloads, replaced when made again; the zip is named for its design ("TT-8F0C21-production-files.zip").
    const download = /\.(zip|dxf|3dm)$/.test(name);
    const saveAs = name === 'production-files.zip' ? `TT-${path.split('/')[2].slice(-6).toUpperCase()}-${name}` : name;
    return new Response(file.stream, {
      headers: {
        'Content-Type': file.blob.contentType,
        'Cache-Control': REPLACED.test(name) || download ? 'private, no-cache' : 'private, max-age=300',
        ...(download ? { 'Content-Disposition': `attachment; filename="${saveAs}"` } : {}),
      },
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}
