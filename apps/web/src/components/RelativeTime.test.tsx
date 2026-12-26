import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import RelativeTime from './RelativeTime';

describe('RelativeTime', () => {
  const mockTime = 1_700_000_000; // Fixed Unix timestamp in seconds

  beforeEach(() => {
    // Mock Date.now() to always return the same value
    vi.useFakeTimers();
    vi.setSystemTime(new Date(mockTime * 1000));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders server text on initial mount (pre-hydration)', () => {
    const targetTime = mockTime + 3 * 24 * 3600; // 3 days in future
    const serverText = 'in 3 days';

    render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    expect(screen.getByText('in 3 days')).toBeInTheDocument();
  });

  it('upgrades to relative time after mount', async () => {
    const targetTime = mockTime + 2 * 3600; // 2 hours in future
    const serverText = 'in 2 hours';

    const { rerender } = render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    // Initially should show server text
    expect(screen.getByText('in 2 hours')).toBeInTheDocument();

    // After useEffect runs, component should update
    // We need to wait for the state update
    await new Promise(resolve => setTimeout(resolve, 0));
    rerender(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    // Should now show relative time (in this test environment with fixed time)
    expect(screen.getByText('in 2h')).toBeInTheDocument();
  });

  it('renders past relative times correctly', async () => {
    const targetTime = mockTime - 5 * 3600; // 5 hours in past
    const serverText = '5 hours ago';

    render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText('5h ago')).toBeInTheDocument();
  });

  it('applies className prop to the span', () => {
    const targetTime = mockTime + 86400; // 1 day
    const className = 'text-sm text-muted-foreground';

    const { container } = render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText="in 1 day"
        className={className}
      />,
    );

    const span = container.querySelector('span');
    expect(span).toHaveClass('text-sm', 'text-muted-foreground');
  });

  it('applies aria-label prop', () => {
    const targetTime = mockTime + 3600;
    const ariaLabel = 'Time until deadline';

    render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText="in 1 hour"
        ariaLabel={ariaLabel}
      />,
    );

    const span = screen.getByLabelText('Time until deadline');
    expect(span).toBeInTheDocument();
  });

  it('handles edge case: "just now"', async () => {
    const targetTime = mockTime; // Same as now
    const serverText = 'just now';

    render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText('just now')).toBeInTheDocument();
  });

  it('renders null safely when serverText is not provided', () => {
    const targetTime = mockTime + 3600;

    const { container } = render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={undefined}
      />,
    );

    const span = container.querySelector('span');
    expect(span).toBeInTheDocument();
    // Initial render should show nothing (undefined rendered as empty)
    expect(span?.textContent).toBe('');
  });

  it('updates relative time when targetSeconds changes', async () => {
    let targetTime = mockTime + 3600;
    const { rerender } = render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText="in 1 hour"
      />,
    );

    await new Promise(resolve => setTimeout(resolve, 0));

    // Update to a different target time
    targetTime = mockTime + 7200; // 2 hours
    rerender(
      <RelativeTime
        targetSeconds={targetTime}
        serverText="in 2 hours"
      />,
    );

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText('in 2h')).toBeInTheDocument();
  });

  it('SSR and client render produce consistent initial state', () => {
    const targetTime = mockTime + 86400; // 1 day
    const serverText = 'in 1 day';

    // Simulate SSR by rendering without useEffect running
    const { container } = render(
      <RelativeTime
        targetSeconds={targetTime}
        serverText={serverText}
      />,
    );

    // Server-side render should show serverText
    expect(container.textContent).toContain('in 1 day');

    // No hydration warning should occur in this test
    // (In a real browser with actual SSR, React would compare and find them matching)
  });
});
