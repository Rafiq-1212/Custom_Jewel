'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

/**
 * Makes a design's production files (DXF, Rhino 3DM, SVG) from its saved
 * drawing: the pendant tool's /api/production-files, which an order runs on
 * its own when it comes in. For when that failed, or the design was ordered
 * before it did. Takes about half a minute; the page then shows the downloads.
 */
export function MakeFilesButton({ job, again }: { job: string; again: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<{ pending?: boolean; error?: string }>({});

  async function make() {
    setState({ pending: true });
    const response = await fetch('/api/production-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ job }),
    }).catch(() => null);
    const json = (await response?.json().catch(() => null)) as { success?: boolean; error?: string } | null;
    if (!response?.ok || !json?.success) {
      setState({ error: json?.error ?? 'The files could not be made. Please try again.' });
      return;
    }
    setState({});
    router.refresh();
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={make}
        disabled={state.pending}
        className={`rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-60 ${again ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'bg-slate-900 text-white hover:bg-slate-800'}`}
      >
        {state.pending ? 'Making the files… about half a minute' : again ? 'Make the files again' : 'Make production files'}
      </button>
      {state.error && (
        <p role="alert" className="text-sm text-rose-600">
          {state.error}
        </p>
      )}
    </div>
  );
}
