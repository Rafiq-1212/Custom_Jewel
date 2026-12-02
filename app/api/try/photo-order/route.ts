/**
 * POST (multipart: file, category, photoConsent) — a shop customer skips the
 * preview and adds the pendant to their cart, or buys it now, with only their photo. Nothing is drawn and
 * none of their designs is used: the photo is kept, and the team makes the
 * design from it after the order ("Make it again" in the admin panel, where
 * it shows as "Photo only").
 *
 * Returns the design's job and reference, used on the cart line like any
 * other design (components/try/TryApp.tsx → public/true-tribute-try.js).
 */

import { archive, orderFolder } from '@/lib/archive';
import { customerOf } from '@/lib/customer-session';
import { markPhotoOnly, photoOrdersToday, recordPhotoConsent } from '@/lib/customers';
import { designRef } from '@/lib/design-ref';
import { isCategoryId } from '@/lib/pendant-categories';
import { trackSketchStarted } from '@/lib/tracking';
import { sniffImageType, validateImageBytes } from '@/lib/validation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A day's photo-only orders per phone; more is somebody filling the store, not shopping. */
const PER_DAY = 10;

function fail(message: string, status: number): Response {
  return Response.json({ success: false, error: message }, { status });
}

export async function POST(request: Request): Promise<Response> {
  const phone = customerOf(request);
  if (!phone) return fail('Please sign in with your mobile number again.', 401);
  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  const category = form?.get('category');
  if (typeof category !== 'string' || !isCategoryId(category)) return fail('Pick a pendant first.', 400);
  if (!(file instanceof File) || file.size === 0) return fail('Please choose a photo.', 400);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const checked = validateImageBytes(bytes, file.size);
  if (!checked.ok) return fail(checked.message, checked.code === 'TOO_LARGE' ? 413 : 415);
  if ((await photoOrdersToday(phone)) >= PER_DAY) return fail('You have sent a lot of photos today. Please call us and we\'ll help.', 429);

  const type = sniffImageType(bytes) ?? 'image/jpeg';
  const folder = orderFolder(bytes);
  const upload = await archive(folder, `upload.${type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'}`, bytes, type);
  if (!upload) return fail('We couldn\'t save your photo. Please try again.', 500);
  const job = `batches/photo-${folder.slice(-10)}`;
  await trackSketchStarted(job, category, 0, { userId: null, phone }, undefined, upload);
  await markPhotoOnly(job, folder);
  const consent = form?.get('photoConsent');
  if (consent === '1' || consent === '0') await recordPhotoConsent(job, consent === '1');
  return Response.json({ success: true, job, ref: designRef(folder) });
}
