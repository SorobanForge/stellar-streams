import * as React from 'react';
import { Button } from './primitives';
import { cn } from './utils';

export interface PaginationProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children'> {
  /** Goes to the previous page. Leave it out on the first page: the button is then disabled. */
  onPrevious?: () => void;
  /** Goes to the next page. Leave it out on the last page: the button is then disabled. */
  onNext?: () => void;
  /** Describes the current page, e.g. `Page 2` or `Showing 21–40`. Announced when it changes. */
  label?: React.ReactNode;
  /** Visible text of the previous button. Defaults to `Previous`. */
  previousLabel?: React.ReactNode;
  /** Visible text of the next button. Defaults to `Next`. */
  nextLabel?: React.ReactNode;
  /** Accessible name of the previous button. Defaults to `Previous page`. */
  previousAriaLabel?: string;
  /** Accessible name of the next button. Defaults to `Next page`. */
  nextAriaLabel?: string;
}

/**
 * Previous / next controls for cursor-based lists, where the total page count
 * is often unknown. Each button is enabled only when its handler is given, so a
 * page passes `onNext` only while there is more to load.
 *
 * Renders a `nav` landmark (named `Pagination` unless `aria-label` says
 * otherwise). Disabled buttons use the native `disabled` attribute, so they
 * leave the tab order.
 */
export function Pagination({
  onPrevious,
  onNext,
  label,
  previousLabel = 'Previous',
  nextLabel = 'Next',
  previousAriaLabel = 'Previous page',
  nextAriaLabel = 'Next page',
  className,
  'aria-label': ariaLabel = 'Pagination',
  ...props
}: PaginationProps) {
  return (
    <nav
      {...props}
      aria-label={ariaLabel}
      className={cn('flex items-center justify-between gap-3', className)}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onPrevious}
        disabled={!onPrevious}
        aria-label={previousAriaLabel}
      >
        {previousLabel}
      </Button>
      {label !== undefined && (
        <span className="text-muted-foreground text-sm" aria-live="polite">
          {label}
        </span>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onNext}
        disabled={!onNext}
        aria-label={nextAriaLabel}
      >
        {nextLabel}
      </Button>
    </nav>
  );
}
