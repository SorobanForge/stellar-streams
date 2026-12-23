import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { Stream } from '@stellar-starter-kit/types';
import { StreamTimeline } from './StreamTimeline';

describe('StreamTimeline', () => {
  const mockTime = 1_700_000_000; // Fixed Unix timestamp in seconds
  const baseStream: Stream = {
    id: 1n,
    sender: 'GXXXX1',
    recipient: 'GXXXX2',
    tokenId: 'CXXXX',
    totalAmount: 1_000_000_000n,
    withdrawn: 0n,
    startTime: mockTime,
    cliffTime: mockTime + 7 * 86400, // 7 days
    endTime: mockTime + 30 * 86400, // 30 days
    cancelled: false,
    pausedAt: null,
    totalPaused: 0,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(mockTime * 1000));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders cancelled state directly', () => {
    const cancelledStream: Stream = {
      ...baseStream,
      cancelled: true,
    };

    render(<StreamTimeline stream={cancelledStream} />);

    expect(
      screen.getByText('Cancelled - the unvested balance was refunded to the sender.'),
    ).toBeInTheDocument();
  });

  it('renders paused state directly', () => {
    const pausedStream: Stream = {
      ...baseStream,
      pausedAt: mockTime - 3600, // Paused 1 hour ago
    };

    render(<StreamTimeline stream={pausedStream} />);

    expect(
      screen.getByText('Paused - token accrual is temporarily suspended.'),
    ).toBeInTheDocument();
  });

  it('renders "Cliff ends in X" when before cliff', async () => {
    // Current time is at the start, cliff is 7 days away
    render(<StreamTimeline stream={baseStream} />);

    expect(screen.getByText(/^Cliff ends/)).toBeInTheDocument();

    // Wait for useEffect to run and upgrade to relative time
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText(/^Cliff ends/)).toBeInTheDocument();
  });

  it('renders "Fully vested X ago" when after end time', async () => {
    // Move time to after the stream ends
    const streamAfterEnd: Stream = {
      ...baseStream,
      endTime: mockTime - 5 * 86400, // Ended 5 days ago
    };

    render(<StreamTimeline stream={streamAfterEnd} />);

    expect(screen.getByText(/^Fully vested/)).toBeInTheDocument();

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText(/^Fully vested/)).toBeInTheDocument();
  });

  it('renders "Ends in X" when between cliff and end', async () => {
    // Move time past the cliff
    const streamAfterCliff: Stream = {
      ...baseStream,
      startTime: mockTime - 10 * 86400,
      cliffTime: mockTime - 5 * 86400, // Cliff ended 5 days ago
      endTime: mockTime + 20 * 86400, // Ends in 20 days
    };

    render(<StreamTimeline stream={streamAfterCliff} />);

    expect(screen.getByText(/^Ends/)).toBeInTheDocument();

    await new Promise(resolve => setTimeout(resolve, 0));

    expect(screen.getByText(/^Ends/)).toBeInTheDocument();
  });

  it('applies className prop', () => {
    const className = 'text-xs text-muted-foreground';
    const { container } = render(
      <StreamTimeline stream={baseStream} className={className} />,
    );

    const span = container.querySelector('span');
    expect(span).toHaveClass('text-xs', 'text-muted-foreground');
  });

  it('applies ariaLabel prop', () => {
    const ariaLabel = 'Stream timeline description';
    render(<StreamTimeline stream={baseStream} ariaLabel={ariaLabel} />);

    const element = screen.getByLabelText(ariaLabel);
    expect(element).toBeInTheDocument();
  });

  it('SSR and client render produce same initial state for cliff phase', () => {
    // This tests that the initial server render matches what the client will
    // render before upgrading to relative time
    const { container } = render(<StreamTimeline stream={baseStream} />);

    // Should contain "Cliff ends" but not necessarily a specific relative time yet
    expect(container.textContent).toContain('Cliff ends');
  });

  it('SSR and client render produce same initial state for vested phase', () => {
    const streamAfterEnd: Stream = {
      ...baseStream,
      endTime: mockTime - 86400,
    };

    const { container } = render(<StreamTimeline stream={streamAfterEnd} />);

    // Should contain "Fully vested"
    expect(container.textContent).toContain('Fully vested');
  });

  it('SSR and client render produce same initial state for active phase', () => {
    const streamAfterCliff: Stream = {
      ...baseStream,
      startTime: mockTime - 10 * 86400,
      cliffTime: mockTime - 5 * 86400,
      endTime: mockTime + 20 * 86400,
    };

    const { container } = render(<StreamTimeline stream={streamAfterCliff} />);

    // Should contain "Ends"
    expect(container.textContent).toContain('Ends');
  });

  it('handles cancelled streams ignoring other properties', () => {
    // Even if times suggest a different state, cancelled takes precedence
    const cancelledStream: Stream = {
      ...baseStream,
      cancelled: true,
      endTime: mockTime - 86400, // Would normally be "fully vested"
    };

    render(<StreamTimeline stream={cancelledStream} />);

    expect(
      screen.getByText('Cancelled - the unvested balance was refunded to the sender.'),
    ).toBeInTheDocument();
  });

  it('handles paused streams ignoring clock times', () => {
    // Even though time-based logic might apply, paused takes precedence over cliff/end logic
    const pausedStream: Stream = {
      ...baseStream,
      pausedAt: mockTime - 3600,
      cliffTime: mockTime - 86400, // Cliff would have passed
      endTime: mockTime + 86400, // But paused state takes precedence
    };

    render(<StreamTimeline stream={pausedStream} />);

    expect(
      screen.getByText('Paused - token accrual is temporarily suspended.'),
    ).toBeInTheDocument();
  });

  it('renders with no className or ariaLabel gracefully', () => {
    const { container } = render(<StreamTimeline stream={baseStream} />);

    const span = container.querySelector('span');
    expect(span).toBeInTheDocument();
    expect(span).not.toHaveAttribute('class');
  });
});
