/** The few pieces every screen of the panel is built from. */

import Link from 'next/link';
import { BASE_PATH } from './base-path';
import type { Range } from './queries';

export function PageTitle({ title, hint, children }: { title: string; hint?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
        {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {note && <div className="mt-1 text-xs text-slate-500">{note}</div>}
    </div>
  );
}

export function Card({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white">
      {title && <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900">{title}</h2>}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-4 py-8 text-center text-sm text-slate-500">{children}</p>;
}

const STATUS_STYLES: Record<string, string> = {
  done: 'bg-emerald-50 text-emerald-700',
  failed: 'bg-rose-50 text-rose-700',
  running: 'bg-amber-50 text-amber-700',
  abandoned: 'bg-slate-100 text-slate-600',
  left_before_photo: 'bg-slate-100 text-slate-600',
  redo_pending: 'bg-amber-50 text-amber-700',
  redone: 'bg-slate-100 text-slate-600',
  photo_only: 'bg-violet-50 text-violet-700',
};

const STATUS_LABELS: Record<string, string> = {
  done: 'Finished',
  failed: 'Failed',
  running: 'In progress',
  abandoned: 'Abandoned while drawing',
  left_before_photo: 'Left before the pendant photo',
  redo_pending: 'Drawing again',
  redone: 'Drawn again (out of frame)',
  photo_only: 'Photo only: no preview, make the design',
};

/** Whether a customer let us use their photo and pendant in marketing; nothing when they were not asked. */
export function MarketingUse({ allowed }: { allowed: boolean | null }) {
  if (allowed === null) return null;
  return allowed ? (
    <div className="mt-1 text-xs font-medium text-emerald-700">OK for marketing</div>
  ) : (
    <div className="mt-1 text-xs font-medium text-rose-700">Not for marketing</div>
  );
}

export function Status({ status }: { status: string }) {
  const label = STATUS_LABELS[status] ?? status;
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[status] ?? 'bg-slate-100 text-slate-700'}`}>{label}</span>;
}

const RANGES: { value: NonNullable<Range['preset']>; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'all', label: 'All time' },
];

const day = 'rounded-md border border-slate-200 bg-white px-2 py-1 text-sm text-slate-700';

/**
 * Links that switch the page between the last week, the last month and
 * everything, and a date selector for any days in between (both included).
 */
export function RangePicker({ path, range }: { path: string; range: Range }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-sm">
        {RANGES.map((r) => (
          <Link
            key={r.value}
            href={`${path}?range=${r.value}`}
            className={`rounded-md px-3 py-1 ${r.value === range.preset ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'}`}
          >
            {r.label}
          </Link>
        ))}
      </div>
      {/* A plain form, so its address needs the panel's base path (lib/base-path.ts). */}
      <form action={path === '/' ? BASE_PATH : `${BASE_PATH}${path}`} className={`flex items-center gap-1.5 rounded-lg border p-0.5 pl-2 text-sm ${range.preset === null ? 'border-slate-900' : 'border-slate-200'} bg-white`}>
        <input type="date" name="from" defaultValue={range.fromDay} aria-label="From" className={day} />
        <span className="text-slate-400">to</span>
        <input type="date" name="to" defaultValue={range.toDay} aria-label="To" className={day} />
        <button type="submit" className="rounded-md bg-slate-900 px-3 py-1 text-white hover:bg-slate-800">
          Show
        </button>
      </form>
    </div>
  );
}

export const th = 'px-4 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-500';
export const td = 'px-4 py-2.5 text-sm text-slate-700';
