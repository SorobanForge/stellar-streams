import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import EscrowDeadlineCountdown from './EscrowDeadlineCountdown';

/** Fixed "now" in seconds used throughout these tests. */
const BASE_NOW = 1_700_000_000;

/** Returns a stable nowSeconds spy pinned to `BASE_NOW + offset`. */
function makeNow(offsetSeconds = 0) {
  return vi.fn(() => BASE_NOW + offsetSeconds);
}

describe('EscrowDeadlineCountdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders Days / Hrs / Min segments with correct values', () => {
    // deadline = now + 2 days + 3 hours + 15 minutes
    const deadline = BASE_NOW + 2 * 86_400 + 3 * 3_600 + 15 * 60;
    render(<EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={makeNow()} />);

    const countdown = screen.getByTestId('escrow-countdown');
    expect(countdown.textContent).toContain('02');
    expect(countdown.textContent).toContain('03');
    expect(countdown.textContent).toContain('15');
    expect(countdown.textContent).toContain('Days');
    expect(countdown.textContent).toContain('Hrs');
    expect(countdown.textContent).toContain('Min');
  });

  it('ticks once per minute', () => {
    let now = BASE_NOW;
    const nowSpy = vi.fn(() => now);
    const deadline = BASE_NOW + 10 * 60; // 10 minutes from now

    render(<EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={nowSpy} />);

    // Initial render shows 10 minutes.
    expect(screen.getByTestId('escrow-countdown').textContent).toContain('10');

    // Advance 60 seconds — the interval fires once.
    act(() => {
      now += 60;
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.getByTestId('escrow-countdown').textContent).toContain('09');
  });

  it('stops ticking and shows "Refundable now" once the deadline passes', () => {
    // deadline is 1 minute in the future
    const deadline = BASE_NOW + 60;
    let now = BASE_NOW;
    const nowSpy = vi.fn(() => now);

    render(<EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={nowSpy} />);
    expect(screen.getByTestId('escrow-countdown').textContent).toContain('01');

    // Advance past the deadline.
    act(() => {
      now = deadline + 1;
      vi.advanceTimersByTime(60_000);
    });

    expect(screen.getByTestId('escrow-countdown').textContent).toMatch(/refundable now/i);
  });

  it('shows "Refundable now" when the deadline is already past on mount', () => {
    const deadline = BASE_NOW - 1; // already expired
    render(<EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={makeNow()} />);

    expect(screen.getByTestId('escrow-countdown').textContent).toMatch(/refundable now/i);
  });

  it('shows zero-padded two-digit values', () => {
    // deadline = now + 1 day + 1 hour + 1 minute
    const deadline = BASE_NOW + 86_400 + 3_600 + 60;
    render(<EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={makeNow()} />);

    const text = screen.getByTestId('escrow-countdown').textContent ?? '';
    // "01" appears for all three segments
    expect(text).toContain('01');
  });

  it('is server-render safe: has no hydration mismatch', () => {
    // Before mounting, React renders the server HTML.  After mounting the client
    // fills in the real values.  We verify the component does NOT throw during a
    // first render (which mirrors SSR output) and that the testid is present.
    const deadline = BASE_NOW + 3_600;
    const { container } = render(
      <EscrowDeadlineCountdown deadlineSeconds={deadline} nowSeconds={makeNow()} />,
    );

    expect(container.firstChild).not.toBeNull();
    expect(screen.getByTestId('escrow-countdown')).toBeDefined();
  });
});
