import Link from 'next/link';
import { BASE_PATH } from '@/lib/base-path';
import { notFound } from 'next/navigation';
import { list } from '@vercel/blob';
import { canSeeCosts, viewerOf } from '@/lib/access';
import { requireScreen } from '@/lib/auth';
import { amount, designRef, rupees, stepName, when } from '@/lib/format';
import { PERSON_LABELS, STAGE_LABELS } from '@/lib/feedback-labels';
import { feedbackOnDesign, generation, redrawsOf } from '@/lib/queries';
import { ordersOf } from '@/lib/shop-queries';
import { MakeFilesButton } from './make-files';
import { RemakeButton } from './remake';
import { Card, Empty, MarketingUse, PageTitle, Stat, Status, td, th } from '@/lib/ui';

interface Saved {
  path: string;
  name: string;
  size: number;
}

/** Everything saved for this order: its own folder, and any later day's folder a product photo went to. */
async function savedFiles(folders: string[]): Promise<Saved[]> {
  if (!process.env.BLOB_READ_WRITE_TOKEN) return [];
  const found = await Promise.all(folders.map((folder) => list({ prefix: `${folder}/` }).catch(() => ({ blobs: [] }))));
  return found
    .flatMap((result) => result.blobs)
    .map((blob) => ({ path: blob.pathname, name: blob.pathname.slice(blob.pathname.lastIndexOf('/') + 1), size: blob.size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function size(bytes: number): string {
  return bytes > 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

const isPicture = (name: string) => /\.(png|jpe?g|webp)$/i.test(name);

function caption(name: string): string {
  if (name.includes('upload.')) return 'Photo as uploaded';
  if (name.includes('photo.')) return 'Customer\'s photo';
  if (name.includes('sketch')) return 'Sketch';
  if (name.includes('product-gold')) return 'Product photo, gold';
  if (name.includes('product-silver')) return 'Product photo, silver';
  if (name.includes('production-files')) return 'Production files (DXF, 3DM, SVG, PNG)';
  if (name.endsWith('.dxf')) return 'DXF for the laser';
  if (name.endsWith('.3dm')) return 'Rhino 3DM';
  return name;
}

export default async function GenerationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ by?: string; phone?: string; status?: string; from?: string }> }) {
  const me = await requireScreen('designs');
  const { id } = await params;
  // Back to the list this design was opened from (a customer's, a team member's, or all designs).
  const list = await searchParams;
  const backQuery = new URLSearchParams(Object.entries(list).filter((e): e is [string, string] => ['by', 'phone', 'status', 'from'].includes(e[0]) && typeof e[1] === 'string' && e[1] !== '')).toString();
  const found = await generation(`batches/${id}`, viewerOf(me));
  if (!found) notFound();
  const { generation: g, steps } = found;
  const folders = [...new Set([g.folder, ...steps.map((s) => (s.file ? s.file.slice(0, s.file.lastIndexOf('/')) : null))].filter((f): f is string => Boolean(f)))];
  const [files, feedback, redraws, orders] = await Promise.all([savedFiles(folders), feedbackOnDesign(g.id), redrawsOf(g.id), ordersOf(g.id)]);
  const pictures = files.filter((f) => isPicture(f.name));
  const downloads = files.filter((f) => !isPicture(f.name));
  const ref = designRef(g.folder);
  // The newest set: the DXF and the Rhino file each on their own, and the zip of everything (lib/production-files.ts in the tool).
  const productionZip = downloads.find((f) => f.name === 'production-files.zip') ?? null;
  const dxf = downloads.find((f) => f.name.endsWith('.dxf')) ?? null;
  const rhino = downloads.find((f) => f.name.endsWith('.3dm')) ?? null;
  const madeFiles = steps.filter((s) => s.kind === 'production_files').at(-1) ?? null;
  const canMakeFiles = Boolean(g.folder) && g.status !== 'photo_only' && Boolean(g.sketchFile);

  return (
    <>
      <Link
        href={`/generations${backQuery ? `?${backQuery}` : ''}`}
        className="mb-4 inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
      >
        <span aria-hidden>←</span> {list.phone ? `Back to customer ${list.phone}` : 'Back to designs'}
      </Link>
      <PageTitle title={`${g.category[0].toUpperCase()}${g.category.slice(1)} pendant${ref ? ` · ${ref}` : ''}`} hint={`${ref ? `Design ID ${ref} · ` : ''}Started ${when(g.createdAt)}`} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Status</div>
          <div className="mt-2">
            <Status status={g.status} />
          </div>
          {g.error && <div className="mt-2 break-words text-xs text-rose-600">{g.error}</div>}
          <MarketingUse allowed={g.photoMarketing} />
        </div>
        <Stat label="Made by" value={g.madeBy ?? 'Before team logins'} note={g.phone && g.madeById ? `for ${g.phone}` : undefined} />
        {canSeeCosts(me) ? (
          <Stat label="Gemini cost" value={rupees(steps.reduce((sum, s) => sum + s.costUsd, 0))} note={`${steps.length} steps`} />
        ) : (
          <Stat label="Steps" value={String(steps.length)} />
        )}
        <Stat label="Finished" value={g.finishedAt ? when(g.finishedAt) : '—'} />
      </div>

      {g.uploadFile && (
        <div className="mt-6">
          <Card title="Make it again">
            <div className="p-4">
              <RemakeButton job={g.id} category={g.category} forCustomer={g.phone !== null} />
            </div>
          </Card>
        </div>
      )}

      {orders.length > 0 && (
        <div className="mt-6">
          <Card title="Bought on the shop">
            <ul className="divide-y divide-slate-100">
              {orders.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
                  <span className="font-medium text-slate-900">
                    {o.orderName ?? o.id} · {o.product ?? 'Pendant'}
                    {o.variant ? ` · ${o.variant}` : ''}
                  </span>
                  <span className="text-slate-500">
                    {o.phone ?? ''} · {when(o.createdAt)} · <span className="font-medium text-emerald-700">{amount(o.orderTotal ?? o.amount, o.currency)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {(orders.length > 0 || productionZip || canMakeFiles) && (
        <div className="mt-6">
          <Card title="Production files">
            <div className="space-y-3 p-4 text-sm">
              {productionZip ? (
                <>
                  <p className="text-slate-600">
                    The DXF for the laser, the 3DM for Rhino (Rhino 5 or later), the SVG and the engraving as a picture, all in millimetres.
                    {madeFiles ? ` Made ${when(madeFiles.createdAt)}${madeFiles.by ? ` by ${madeFiles.by}` : ''}.` : ''}
                  </p>
                  <div className="flex flex-wrap gap-3">
                    {/* The DXF leads: it is the file the laser takes. Sets made before it was kept on its own have it in the zip only. */}
                    {dxf && (
                      <a href={`${BASE_PATH}/api/file?path=${encodeURIComponent(dxf.path)}`} className="rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800">
                        Download DXF ({size(dxf.size)})
                      </a>
                    )}
                    <a
                      href={`${BASE_PATH}/api/file?path=${encodeURIComponent(productionZip.path)}`}
                      className={dxf ? 'rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 hover:bg-slate-50' : 'rounded-lg bg-slate-900 px-4 py-2 font-medium text-white hover:bg-slate-800'}
                    >
                      Download all (zip, {size(productionZip.size)})
                    </a>
                    {rhino && (
                      <a href={`${BASE_PATH}/api/file?path=${encodeURIComponent(rhino.path)}`} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-medium text-slate-700 hover:bg-slate-50">
                        Download 3DM ({size(rhino.size)})
                      </a>
                    )}
                  </div>
                </>
              ) : (
                <p className="text-slate-600">
                  {orders.length > 0
                    ? 'Not made yet. They are made on their own when the order comes in, within a minute or two; if they have not appeared, make them here.'
                    : 'Not made yet. They are made on their own when this design is ordered, or you can make them now.'}
                </p>
              )}
              {canMakeFiles ? (
                <MakeFilesButton job={g.id} again={Boolean(productionZip)} />
              ) : (
                <p className="text-slate-500">This design has no drawing yet. Make it from the uploaded photo first.</p>
              )}
            </div>
          </Card>
        </div>
      )}

      {(g.parentId || redraws.length > 0) && (
        <div className="mt-6">
          <Card title="Redraws">
            <div className="space-y-2 p-4 text-sm">
              {g.parentId && (
                <div>
                  This is a redraw of{' '}
                  <Link href={`/generations/${g.parentId.replace('batches/', '')}`} className="font-medium text-slate-900 underline">
                    an earlier drawing
                  </Link>
                  , with these corrections from the shop:
                  {g.corrections && <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-slate-50 p-3 font-sans text-xs text-slate-700">{g.corrections}</pre>}
                </div>
              )}
              {redraws.map((r) => (
                <div key={r.id}>
                  Redrawn from feedback on {when(r.createdAt)}:{' '}
                  <Link href={`/generations/${r.id.replace('batches/', '')}`} className="font-medium text-slate-900 underline">
                    open the redraw
                  </Link>{' '}
                  <Status status={r.status} />
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      <div className="mt-6">
        <Card title="Feedback">
          {feedback.length === 0 ? (
            <Empty>No feedback on this design yet.</Empty>
          ) : (
            <ul className="divide-y divide-slate-100">
              {feedback.map((f) => (
                <li key={f.id} className="space-y-1 px-4 py-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span>{f.rating === 'good' ? '👍' : '👎'}</span>
                    <span className="font-medium text-slate-900">{STAGE_LABELS[f.stage] ?? f.stage}</span>
                    <span className="text-slate-500">
                      · {f.by ?? 'Unknown'} · {when(f.createdAt)}
                    </span>
                    {f.rating === 'bad' && (
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${f.status === 'fixed' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>
                        {f.status === 'fixed' ? 'Fixed' : 'Open'}
                      </span>
                    )}
                  </div>
                  {f.issueLabels.length > 0 && <div className="text-slate-700">{f.issueLabels.join(' · ')}</div>}
                  {f.person && f.person !== 'all' && <div className="text-slate-500">About: {PERSON_LABELS[f.person] ?? f.person}</div>}
                  {f.note && <blockquote className="border-l-2 border-slate-200 pl-3 text-slate-700">{f.note}</blockquote>}
                  {f.redrawJob && (
                    <Link href={`/generations/${f.redrawJob.replace('batches/', '')}`} className="text-xs text-slate-900 underline">
                      Redrawn from this feedback
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-6">
        <Card title="From photo to pendant">
          {pictures.length === 0 ? (
            <Empty>No pictures were saved for this generation.</Empty>
          ) : (
            <div className="grid grid-cols-2 gap-4 p-4 md:grid-cols-4">
              {pictures.map((f) => (
                <figure key={f.path}>
                  <a href={`${BASE_PATH}/api/file?path=${encodeURIComponent(f.path)}`} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {/* eslint-disable-next-line @next/next/no-img-element -- served by our own signed-in route, not a public URL */}
                    <img src={`${BASE_PATH}/api/file?path=${encodeURIComponent(f.path)}&w=480`} alt={caption(f.name)} loading="lazy" className="aspect-square w-full object-contain" />
                  </a>
                  <figcaption className="mt-1.5 text-xs text-slate-600">
                    {caption(f.name)} <span className="text-slate-400">· {size(f.size)}</span>
                  </figcaption>
                </figure>
              ))}
            </div>
          )}
          {downloads.length > 0 && (
            <ul className="border-t border-slate-100">
              {downloads.map((f) => (
                <li key={f.path} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <span className="text-slate-700">
                    {caption(f.name)} <span className="text-slate-400">· {size(f.size)}</span>
                  </span>
                  <a href={`${BASE_PATH}/api/file?path=${encodeURIComponent(f.path)}`} className="font-medium text-slate-900 underline">
                    Download
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-6">
        <Card title={canSeeCosts(me) ? 'Every step, and what it cost' : 'Every step'}>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr>
                  <th className={th}>When</th>
                  <th className={th}>Step</th>
                  <th className={th}>By</th>
                  <th className={th}>Detail</th>
                  {canSeeCosts(me) && <th className={th}>Cost</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {steps.map((s) => (
                  <tr key={s.id}>
                    <td className={`${td} whitespace-nowrap`}>{when(s.createdAt)}</td>
                    <td className={`${td} font-medium text-slate-900`}>{stepName(s.kind)}</td>
                    <td className={`${td} whitespace-nowrap`}>{s.by ?? '—'}</td>
                    <td className={`${td} break-words`}>{s.detail ?? '—'}</td>
                    {canSeeCosts(me) && <td className={`${td} whitespace-nowrap tabular-nums`}>{rupees(s.costUsd)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </>
  );
}
