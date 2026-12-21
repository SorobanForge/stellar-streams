'use client';

import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { cn } from './utils';

export interface CopyButtonProps {
  /** Exact text written to the clipboard when clicked. */
  value: string;
  /** Describes what is being copied (e.g. "recipient address", "contract id", "transaction hash"). */
  label: string;
  /** Milliseconds to show the "Copied" or "Copy failed" feedback. Defaults to `2000`. */
  resetMs?: number;
  /** Called after a successful copy. */
  onCopy?: (value: string) => void;
  /** Called when neither the Clipboard API nor the fallback could copy. */
  onCopyError?: (value: string) => void;
  className?: string;
}

/** What the button is showing: ready to copy, just copied, or the last copy failed. */
export type CopyButtonState = 'idle' | 'copied' | 'error';

/**
 * Fallback for non-secure contexts (e.g. plain HTTP) where `navigator.clipboard`
 * is unavailable or rejects.
 */
function copyWithExecCommand(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';

  const previouslyFocused =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(textarea);
  textarea.select();
  textarea.setSelectionRange?.(0, text.length);

  let copied: boolean;
  try {
    copied = typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    if (previouslyFocused?.isConnected) previouslyFocused.focus();
  }
  return copied;
}

async function writeToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyWithExecCommand(text);
    }
  }
  return copyWithExecCommand(text);
}

/**
 * Copy-to-clipboard button with accessible labels and transient feedback.
 *
 * Writes with the Clipboard API, falling back to `execCommand('copy')` where
 * that API is missing or rejects (plain HTTP, some embedded browsers). A
 * successful copy shows "Copied"; a copy that fails both ways shows "Copy
 * failed" instead of throwing. Either state returns to idle after `resetMs`.
 */
export function CopyButton({
  value,
  label,
  resetMs = 2000,
  onCopy,
  onCopyError,
  className,
}: CopyButtonProps) {
  const [state, setState] = useState<CopyButtonState>('idle');
  const copied = state === 'copied';
  const failed = state === 'error';
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const copyLabel = /^copy\b/i.test(label) ? label : `Copy ${label}`;
  const copiedLabel = /^copy\b/i.test(label)
    ? label.replace(/^copy\b/i, 'Copied')
    : `Copied ${label}`;
  const failedLabel = `Could not copy ${label.replace(/^copy\s+/i, '')}`;

  const handleCopy = async () => {
    if (!value) return;
    let ok: boolean;
    try {
      ok = await writeToClipboard(value);
    } catch {
      ok = false;
    }
    if (!mountedRef.current) return;

    setState(ok ? 'copied' : 'error');
    if (ok) onCopy?.(value);
    else onCopyError?.(value);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      if (mountedRef.current) setState('idle');
    }, resetMs);
  };

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      disabled={!value}
      data-state={state}
      aria-label={copied ? copiedLabel : failed ? failedLabel : copyLabel}
      title={copied ? 'Copied' : failed ? 'Copy failed' : copyLabel}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-800 bg-slate-900/60 px-2 py-1 text-[11px] font-medium text-slate-400 transition hover:border-slate-700 hover:text-white focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
        copied && 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:text-emerald-200',
        failed && 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:text-rose-200',
        className,
      )}
    >
      {copied ? (
        <>
          <Check aria-hidden="true" className="h-3 w-3 text-emerald-400" />
          <span>Copied</span>
        </>
      ) : failed ? (
        <>
          <AlertCircle aria-hidden="true" className="h-3 w-3 text-rose-400" />
          <span role="status">Copy failed</span>
        </>
      ) : (
        <Copy aria-hidden="true" className="h-3 w-3" />
      )}
    </button>
  );
}
