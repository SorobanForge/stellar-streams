import * as React from 'react';
import { cn } from './utils';

export interface DescriptionListItem {
  /** The term, e.g. `Recipient`. */
  label: React.ReactNode;
  /** The value: text, an `InlineCode`, a badge, anything renderable. */
  value: React.ReactNode;
  /** React key; defaults to the label when it is a string, else the index. */
  key?: React.Key;
}

export interface DescriptionListProps extends Omit<
  React.HTMLAttributes<HTMLDListElement>,
  'children'
> {
  items: DescriptionListItem[];
  /**
   * `inline` puts each label beside its value from the `sm` breakpoint (the
   * default); `stacked` always puts the value under its label.
   */
  layout?: 'inline' | 'stacked';
}

/**
 * Label/value pairs, such as a stream's or an escrow's details, as a real
 * definition list (`dl` / `dt` / `dd`), so assistive tech announces each term
 * with its value.
 *
 * Labels keep a fixed column and never shrink; a long value, like an address
 * or hash, wraps within its own column (`break-words`, `min-w-0`) instead of
 * pushing its label away.
 */
export function DescriptionList({
  items,
  layout = 'inline',
  className,
  ...props
}: DescriptionListProps) {
  const inline = layout === 'inline';
  return (
    <dl {...props} className={cn('divide-y divide-slate-900 text-sm', className)}>
      {items.map((item, index) => (
        <div
          key={item.key ?? (typeof item.label === 'string' ? item.label : index)}
          className={cn(
            'py-2.5',
            inline
              ? 'grid gap-1 sm:grid-cols-[minmax(8rem,12rem)_minmax(0,1fr)] sm:gap-4'
              : 'grid gap-1',
          )}
        >
          <dt className="text-muted-foreground shrink-0 font-medium">{item.label}</dt>
          <dd className="text-foreground min-w-0 [overflow-wrap:anywhere] break-words">
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
