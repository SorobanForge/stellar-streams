import React from 'react';
import Link from 'next/link';
import { ArrowLeft, SearchX } from 'lucide-react';
import { Footer } from '@stellar-starter-kit/ui';
import { AppHeader } from './AppHeader';

export interface StreamNotFoundProps {
  /** The stream id that was looked up but does not exist on chain. */
  id: string;
}

/**
 * Friendly dead-end for a stream lookup that resolved to `null`.
 *
 * It renders inside the streams route instead of throwing, so the route error
 * boundary stays untouched and the requested id plus a way back are visible.
 */
export function StreamNotFound({ id }: StreamNotFoundProps) {
  return (
    <div className="bg-background text-foreground flex min-h-screen flex-col selection:bg-purple-500/30 selection:text-purple-200">
      <AppHeader />

      <main className="relative z-10 mx-auto flex w-full max-w-3xl flex-1 flex-col items-center justify-center px-6 py-24 text-center">
        <div
          className="flex h-16 w-16 items-center justify-center rounded-2xl border border-amber-500/20 bg-amber-500/5 text-amber-400"
          aria-hidden="true"
        >
          <SearchX className="h-8 w-8" />
        </div>

        <p className="mt-6 text-xs font-semibold tracking-[0.3em] text-amber-400 uppercase">
          Stream not found
        </p>
        <h1 className="text-foreground mt-4 text-4xl font-extrabold tracking-tight sm:text-5xl">
          No stream with id <span className="font-mono">#{id}</span>
        </h1>
        <p className="text-foreground/80 mt-4 max-w-xl text-lg leading-relaxed font-light">
          Stream <span className="font-mono">#{id}</span> does not exist on this network. Check the
          id and try again. Other streams are on-chain and unaffected.
        </p>

        <div className="mt-10 flex w-full flex-col justify-center gap-3 sm:flex-row">
          <Link
            href="/streams"
            className="focus-visible:ring-offset-background inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-600 to-cyan-500 px-6 py-3 text-sm font-semibold text-white shadow-lg transition hover:brightness-110 focus-visible:ring-2 focus-visible:ring-cyan-300 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Back to streams
          </Link>
        </div>
      </main>

      <Footer />
    </div>
  );
}
