'use client';

import React, { useEffect, useState } from 'react';

export interface EscrowDeadlineCountdownProps {
  /** Unix timestamp in seconds. */
  deadlineSeconds: number;
  /**
   * Returns the current time in seconds. Injected so tests can control the
   * clock without fake timers bleeding across cases.
   * @default () => Math.floor(Date.now() / 1000)
   */
  nowSeconds?: () => number;
}

interface TimeLeft {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  expired: boolean;
}

function computeTimeLeft(deadlineSeconds: number, nowSeconds: () => number): TimeLeft {
  const remaining = deadlineSeconds - nowSeconds();
  if (remaining <= 0) {
    return { days: 0, hours: 0, minutes: 0, seconds: 0, expired: true };
  }
  const days = Math.floor(remaining / 86_400);
  const hours = Math.floor((remaining % 86_400) / 3_600);
  const minutes = Math.floor((remaining % 3_600) / 60);
  const seconds = remaining % 60;
  return { days, hours, minutes, seconds, expired: false };
}

/**
 * Shows a live countdown to the escrow refund-unlock deadline. The timer
 * ticks once per minute (as required), stops at zero, and is safe to render
 * on the server — the initial render always shows the placeholder `--` values
 * to avoid hydration mismatches caused by a time difference between server and
 * client.
 *
 * Usage:
 * ```tsx
 * <EscrowDeadlineCountdown deadlineSeconds={Number(escrow.deadline)} />
 * ```
 */
export default function EscrowDeadlineCountdown({
  deadlineSeconds,
  nowSeconds = () => Math.floor(Date.now() / 1000),
}: EscrowDeadlineCountdownProps) {
  // `null` means "not yet mounted on the client" — renders placeholder dashes
  // so the SSR HTML and the first client paint are identical.
  const [timeLeft, setTimeLeft] = useState<TimeLeft | null>(null);

  useEffect(() => {
    // Compute immediately on mount so the countdown is visible without waiting
    // for the first tick.
    setTimeLeft(computeTimeLeft(deadlineSeconds, nowSeconds));

    const id = setInterval(() => {
      setTimeLeft((prev) => {
        // Once expired we stop ticking.
        if (prev?.expired) {
          clearInterval(id);
          return prev;
        }
        return computeTimeLeft(deadlineSeconds, nowSeconds);
      });
    }, 60_000);

    return () => clearInterval(id);
  }, [deadlineSeconds, nowSeconds]);

  // Server / pre-hydration: render stable placeholder so there is no mismatch.
  if (timeLeft === null) {
    return (
      <div
        data-testid="escrow-countdown"
        className="mt-2 flex items-center gap-3 font-mono text-xs tabular-nums"
        aria-label="Countdown to refund unlock"
      >
        {(['Days', 'Hrs', 'Min'] as const).map((label) => (
          <span key={label} className="flex flex-col items-center">
            <span className="text-foreground text-sm font-bold">--</span>
            <span className="text-muted-foreground text-[9px] uppercase">{label}</span>
          </span>
        ))}
      </div>
    );
  }

  if (timeLeft.expired) {
    return (
      <div
        data-testid="escrow-countdown"
        className="mt-2 text-xs font-semibold text-emerald-600 dark:text-emerald-400"
        aria-label="Escrow is now refundable"
      >
        Refundable now
      </div>
    );
  }

  const segments = [
    { label: 'Days', value: timeLeft.days },
    { label: 'Hrs', value: timeLeft.hours },
    { label: 'Min', value: timeLeft.minutes },
  ];

  return (
    <div
      data-testid="escrow-countdown"
      className="mt-2 flex items-center gap-3 font-mono text-xs tabular-nums"
      aria-label={`Time until refund unlock: ${timeLeft.days}d ${timeLeft.hours}h ${timeLeft.minutes}m`}
    >
      {segments.map(({ label, value }) => (
        <span key={label} className="flex flex-col items-center">
          <span className="text-foreground text-sm font-bold">
            {String(value).padStart(2, '0')}
          </span>
          <span className="text-muted-foreground text-[9px] uppercase">{label}</span>
        </span>
      ))}
    </div>
  );
}
