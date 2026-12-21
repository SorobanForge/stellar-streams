import * as React from 'react';
import { cn } from './utils';

/** Where an item stands: already happened, happening now, or still to come. */
export type TimelineItemState = 'done' | 'current' | 'pending';

export interface TimelineItem {
  title: React.ReactNode;
  /** Secondary text, such as a date or an amount. */
  description?: React.ReactNode;
  state: TimelineItemState;
  /** React key; defaults to the index. */
  key?: React.Key;
}

export interface TimelineProps extends Omit<React.OlHTMLAttributes<HTMLOListElement>, 'children'> {
  /** In order: the first item is the earliest. */
  items: TimelineItem[];
}

const markerClasses: Record<TimelineItemState, string> = {
  done: 'border-emerald-500 bg-emerald-500',
  current: 'border-purple-500 bg-purple-500/20 ring-4 ring-purple-500/20',
  pending: 'border-slate-700 bg-transparent',
};

const titleClasses: Record<TimelineItemState, string> = {
  done: 'text-foreground',
  current: 'text-foreground font-semibold',
  pending: 'text-muted-foreground',
};

/** Read out with each item, since the marker colours are not visible to everyone. */
const stateText: Record<TimelineItemState, string> = {
  done: 'Completed',
  current: 'Current',
  pending: 'Upcoming',
};

/**
 * An ordered list of steps, such as a stream's history or an escrow's
 * milestones, each done, current or pending.
 *
 * It renders an `ol`, so assistive tech announces the count and each step's
 * position. The current step has `aria-current="step"`, and each step carries
 * its state as visually hidden text, so the state is not conveyed by colour
 * alone.
 */
export function Timeline({ items, className, ...props }: TimelineProps) {
  return (
    <ol {...props} className={cn('relative space-y-4', className)}>
      {items.map((item, index) => (
        <li
          key={item.key ?? index}
          data-state={item.state}
          aria-current={item.state === 'current' ? 'step' : undefined}
          className="relative flex gap-3"
        >
          <span className="relative flex w-3 shrink-0 flex-col items-center" aria-hidden="true">
            <span
              data-marker
              className={cn('mt-1 h-3 w-3 rounded-full border-2', markerClasses[item.state])}
            />
            {index < items.length - 1 && (
              <span
                className={cn(
                  'mt-1 w-px flex-1',
                  item.state === 'done' ? 'bg-emerald-500/50' : 'bg-slate-800',
                )}
              />
            )}
          </span>
          <div className="min-w-0 pb-1">
            <p className={cn('text-sm', titleClasses[item.state])}>
              <span className="sr-only">{stateText[item.state]}: </span>
              {item.title}
            </p>
            {item.description !== undefined && (
              <p className="text-muted-foreground text-xs">{item.description}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
