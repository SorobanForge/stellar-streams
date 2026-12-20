import * as React from 'react';
import { cn } from './utils';

export interface InlineCodeProps extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'children'> {
  /** The id, hash or address to show. */
  value: string;
  /**
   * Shown in place of an empty value, so a missing id reads as missing rather
   * than as a blank gap. Defaults to an em dash.
   */
  placeholder?: React.ReactNode;
  /**
   * Values longer than this many characters are shortened in the middle
   * (`CABC…XYZ1`), keeping both ends, which is how people compare ids.
   * Defaults to 16. The full value is always in the `title`.
   */
  maxLength?: number;
  /** Trailing slot, usually a `CopyButton` for the same value. */
  action?: React.ReactNode;
}

/** Shortens `value` to about `maxLength` characters by cutting out its middle. */
export function middleTruncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const keep = Math.max(1, maxLength - 1);
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${value.slice(0, head)}…${tail > 0 ? value.slice(-tail) : ''}`;
}

/**
 * A monospace inline value such as a contract id, transaction hash or account
 * address.
 *
 * A long value is shortened in the middle, with the full value in the `title`
 * (so it shows on hover) and in an `aria-label` (so a screen reader reads all
 * of it rather than the ellipsis). An empty value shows `placeholder`. Pass
 * `action` for a trailing control such as a copy button.
 */
export function InlineCode({
  value,
  placeholder = '—',
  maxLength = 16,
  action,
  className,
  ...props
}: InlineCodeProps) {
  const empty = value.length === 0;
  const shown = empty ? null : middleTruncate(value, maxLength);
  const truncated = !empty && shown !== value;

  return (
    <span
      {...props}
      data-empty={empty || undefined}
      className={cn('inline-flex max-w-full items-center gap-1.5 align-middle', className)}
    >
      <code
        title={empty ? undefined : value}
        aria-label={truncated ? value : undefined}
        className={cn(
          'min-w-0 truncate rounded-md border border-slate-800 bg-slate-900/60 px-1.5 py-0.5 font-mono text-xs',
          empty ? 'text-muted-foreground' : 'text-slate-200',
        )}
      >
        {empty ? placeholder : shown}
      </code>
      {action}
    </span>
  );
}
