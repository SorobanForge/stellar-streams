'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { Escrow } from '@stellar-starter-kit/types';

/** The slice of the SDK `EscrowClient` this list needs. */
export interface RecentEscrowsSource {
  listRecentEscrowIds(options?: { limit?: number }): Promise<bigint[]>;
  getEscrow(id: bigint): Promise<Escrow | null>;
}

export interface RecentEscrowsProps {
  client: RecentEscrowsSource;
  /** Href of the existing escrow detail view for one id. */
  detailHref: (id: string) => string;
  limit?: number;
}

interface Row {
  id: string;
  status: Escrow['status'] | 'unknown';
}

type State =
  { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; rows: Row[] };

/**
 * Index of recently created escrows, read from contract events through the
 * SDK. Each row links to the existing escrow detail (lookup) view.
 */
export function RecentEscrows({ client, detailHref, limit = 20 }: RecentEscrowsProps) {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    let cancelled = false;
    setState({ kind: 'loading' });
    (async () => {
      try {
        const ids = await client.listRecentEscrowIds({ limit });
        const rows = await Promise.all(
          ids.map(async (id): Promise<Row> => {
            const escrow = await client.getEscrow(id).catch(() => null);
            return { id: id.toString(), status: escrow?.status ?? 'unknown' };
          }),
        );
        if (!cancelled) setState({ kind: 'ready', rows });
      } catch (err) {
        if (!cancelled) {
          setState({
            kind: 'error',
            message: err instanceof Error ? err.message : 'Could not load recent escrows.',
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, limit, attempt]);

  return (
    <section
      aria-labelledby="recent-escrows-heading"
      className="border-border bg-card mb-8 rounded-2xl border p-6"
    >
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 id="recent-escrows-heading" className="text-foreground text-lg font-semibold">
          Recent escrows
        </h2>
        <button
          type="button"
          onClick={retry}
          disabled={state.kind === 'loading'}
          className="text-muted-foreground hover:text-foreground text-xs font-medium disabled:opacity-50"
        >
          Refresh
        </button>
      </div>

      {state.kind === 'loading' && (
        <p role="status" className="text-muted-foreground text-sm">
          Loading recent escrows…
        </p>
      )}

      {state.kind === 'error' && (
        <div role="alert" className="text-sm text-rose-700 dark:text-rose-300">
          <p>Could not load recent escrows: {state.message}</p>
          <button type="button" onClick={retry} className="mt-2 font-semibold underline">
            Try again
          </button>
        </div>
      )}

      {state.kind === 'ready' && state.rows.length === 0 && (
        <p className="text-muted-foreground text-sm">
          No escrows were created in the recent event window.
        </p>
      )}

      {state.kind === 'ready' && state.rows.length > 0 && (
        <ul className="divide-border divide-y">
          {state.rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between py-2 text-sm">
              <a
                href={detailHref(row.id)}
                className="font-mono text-cyan-700 hover:underline dark:text-cyan-400"
              >
                Escrow #{row.id}
              </a>
              <span
                className="text-muted-foreground capitalize"
                data-testid={`escrow-status-${row.id}`}
              >
                {row.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export default RecentEscrows;
