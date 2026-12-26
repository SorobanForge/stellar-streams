'use client';

import React, { useEffect, useState } from 'react';
import { formatRelativeTime } from '@stellar-starter-kit/utils';

export interface RelativeTimeProps {
  /**
   * Target Unix timestamp in seconds.
   */
  targetSeconds: number;
  /**
   * If provided, renders this stable text server-side instead of a placeholder.
   * The client will upgrade to relative time after hydration.
   *
   * Example: "Ends in 3 days" (server) → "Ends in 2d" (after client hydration)
   */
  serverText?: string;
  /**
   * Optional CSS class for the wrapper span.
   */
  className?: string;
  /**
   * Optional aria-label for accessibility.
   */
  ariaLabel?: string;
}

/**
 * Renders a stable value on the server and upgrades to a relative time format
 * on the client. This prevents hydration mismatches caused by time differences
 * between server and client.
 *
 * Usage:
 * ```tsx
 * <RelativeTime targetSeconds={stream.endTime} serverText="Ends in X days" />
 * ```
 *
 * On server: renders "Ends in X days" (passed as serverText)
 * On client: immediately upgrades to "Ends in 2d" (relative time format)
 */
export default function RelativeTime({
  targetSeconds,
  serverText,
  className,
  ariaLabel,
}: RelativeTimeProps) {
  // `null` means "not yet mounted on the client" — renders the server text so
  // the SSR HTML and the first client paint are identical.
  const [relativeTime, setRelativeTime] = useState<string | null>(null);

  useEffect(() => {
    // Compute immediately on mount so the relative time is visible without
    // waiting for any interval.
    const nowSeconds = Math.floor(Date.now() / 1000);
    setRelativeTime(formatRelativeTime(targetSeconds, nowSeconds));
  }, [targetSeconds]);

  // Server / pre-hydration: render stable text so there is no mismatch.
  if (relativeTime === null) {
    return (
      <span className={className} aria-label={ariaLabel}>
        {serverText}
      </span>
    );
  }

  return (
    <span className={className} aria-label={ariaLabel}>
      {relativeTime}
    </span>
  );
}
