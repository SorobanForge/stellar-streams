'use client';

import React from 'react';
import type { Stream } from '@stellar-starter-kit/types';
import { formatRelativeTime } from '@stellar-starter-kit/utils';
import RelativeTime from './RelativeTime';

export interface StreamTimelineProps {
  /**
   * The stream to describe.
   */
  stream: Stream;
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
 * Generates a stable server-side description of the stream timeline,
 * which is upgraded to relative time on the client.
 *
 * Returns a one-line description like:
 * - "Cancelled - the unvested balance was refunded to the sender."
 * - "Paused - token accrual is temporarily suspended."
 * - "Cliff ends in 3 days"
 * - "Fully vested 2 days ago"
 * - "Ends in 10 days"
 *
 * @param stream The stream to describe
 * @param nowSeconds Current Unix time in seconds (used for server-side text generation)
 * @returns A human-readable description of the stream's current state
 */
function computeStreamTimelineDescription(stream: Stream, nowSeconds: number): string {
  if (stream.cancelled) {
    return 'Cancelled - the unvested balance was refunded to the sender.';
  }
  if (stream.pausedAt != null) {
    return 'Paused - token accrual is temporarily suspended.';
  }
  if (nowSeconds < stream.cliffTime) {
    const relTime = formatRelativeTime(stream.cliffTime, nowSeconds);
    return `Cliff ends ${relTime}`;
  }
  if (nowSeconds >= stream.endTime) {
    const relTime = formatRelativeTime(stream.endTime, nowSeconds);
    return `Fully vested ${relTime}`;
  }
  const relTime = formatRelativeTime(stream.endTime, nowSeconds);
  return `Ends ${relTime}`;
}

/**
 * Renders a one-line description of a stream's timeline, with stable server
 * rendering and client-side upgrade to relative time.
 *
 * Usage:
 * ```tsx
 * <StreamTimeline stream={stream} />
 * ```
 *
 * On server: renders a description with the initial time calculation
 * On client: immediately upgrades the time components to relative format
 */
export function StreamTimeline({
  stream,
  className,
  ariaLabel,
}: StreamTimelineProps) {
  // Cancelled and paused states don't depend on the clock, so render them
  // directly without RelativeTime.
  if (stream.cancelled) {
    return (
      <span className={className} aria-label={ariaLabel}>
        Cancelled - the unvested balance was refunded to the sender.
      </span>
    );
  }

  if (stream.pausedAt != null) {
    return (
      <span className={className} aria-label={ariaLabel}>
        Paused - token accrual is temporarily suspended.
      </span>
    );
  }

  // For time-dependent states, we need to determine which case applies at
  // server time, then pass the description prefix and target time to RelativeTime.
  const nowSeconds = Math.floor(Date.now() / 1000);

  if (nowSeconds < stream.cliffTime) {
    return (
      <span className={className} aria-label={ariaLabel}>
        Cliff ends{' '}
        <RelativeTime
          targetSeconds={stream.cliffTime}
          serverText={formatRelativeTime(stream.cliffTime, nowSeconds)}
        />
      </span>
    );
  }

  if (nowSeconds >= stream.endTime) {
    return (
      <span className={className} aria-label={ariaLabel}>
        Fully vested{' '}
        <RelativeTime
          targetSeconds={stream.endTime}
          serverText={formatRelativeTime(stream.endTime, nowSeconds)}
        />
      </span>
    );
  }

  return (
    <span className={className} aria-label={ariaLabel}>
      Ends{' '}
      <RelativeTime
        targetSeconds={stream.endTime}
        serverText={formatRelativeTime(stream.endTime, nowSeconds)}
      />
    </span>
  );
}
