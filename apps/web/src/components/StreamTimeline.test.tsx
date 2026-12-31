import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Stream } from '@stellar-starter-kit/types';
import { StreamTimeline } from './StreamTimeline';

describe('StreamTimeline', () => {
  const mockTime = 1_700_000_000; // Fixed Unix timestamp in seconds
  const baseStream: Stream = {
    id: '1',
    sender: 'GXXXX1',
    recipient: 'GXXXX2',
    token: 'CXXXX',
    totalAmount: '1000000000',
    withdrawn: '0',
    startTime: mockTime,
    cliffTime: mockTime + 7 * 86400, // 7 days
    endTime: mockTime + 30 * 86400, // 30 days
    label: '',
    reference: '',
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
    ).toBeTruthy();
  });

  it('renders paused state directly', () => {
    const pausedStream: Stream = {
      ...baseStream,
      pausedAt: mockTime - 3600, // Paused 1 hour ago
    };

    render(<StreamTimeline stream={pausedStream} />);

    expect(
      screen.getByText('Paused - token accrual is temporarily suspended.'),
    ).toBeTruthy();
  });

  it('renders "Cliff ends in X" when before cliff', () => {
    render(<StreamTimeline stream={baseStream} />);

    const el = screen.getByText(/^Cliff ends/);
    expect(el).toBeTruthy();
    // After mount RelativeTime upgrades to relative format.
    expect(el.textContent).toContain('Cliff ends');
    expect(el.textContent).toContain('in 7d');
  });

  it('renders "Fully vested X ago" when after end time', () => {
    const streamAfterEnd: Stream = {
      ...baseStream,
      startTime: mockTime - 30 * 86400,
      cliffTime: mockTime - 10 * 86400,
      endTime: mockTime - 5 * 86400, // Ended 5 days ago
    };

    render(<StreamTimeline stream={streamAfterEnd} />);

    const el = screen.getByText(/^Fully vested/);
    expect(el.textContent).toContain('Fully vested');
    expect(el.textContent).toContain('5d ago');
  });

  it('renders "Ends in X" when between cliff and end', () => {
    const streamAfterCliff: Stream = {
      ...baseStream,
      startTime: mockTime - 10 * 86400,
      cliffTime: mockTime - 5 * 86400, // Cliff ended 5 days ago
      endTime: mockTime + 20 * 86400, // Ends in 20 days
    };

    render(<StreamTimeline stream={streamAfterCliff} />);

    const el = screen.getByText(/^Ends/);
    expect(el.textContent).toContain('Ends');
    expect(el.textContent).toContain('in 20d');
  });

  it('applies className prop', () => {
    const className = 'text-xs text-muted-foreground';
    const { container } = render(<StreamTimeline stream={baseStream} className={className} />);

    const span = container.querySelector('span');
    expect(span).not.toBeNull();
    expect(span?.className).toContain('text-xs');
    expect(span?.className).toContain('text-muted-foreground');
  });

  it('applies ariaLabel prop', () => {
    const ariaLabel = 'Stream timeline description';
    render(<StreamTimeline stream={baseStream} ariaLabel={ariaLabel} />);

    const element = screen.getByLabelText(ariaLabel);
    expect(element).toBeTruthy();
  });

  it('SSR and client render produce same initial state for cliff phase', () => {
    const html = renderToStaticMarkup(React.createElement(StreamTimeline, { stream: baseStream }));
    // Server renders the stable computed relative string.
    expect(html).toContain('Cliff ends');
    expect(html).toContain('in 7d');

    const { container } = render(<StreamTimeline stream={baseStream} />);
    expect(container.textContent).toContain('Cliff ends');
    expect(container.textContent).toContain('in 7d');
  });

  it('SSR and client render produce same initial state for vested phase', () => {
    const streamAfterEnd: Stream = {
      ...baseStream,
      startTime: mockTime - 30 * 86400,
      cliffTime: mockTime - 10 * 86400,
      endTime: mockTime - 86400,
    };

    const html = renderToStaticMarkup(React.createElement(StreamTimeline, { stream: streamAfterEnd }));
    expect(html).toContain('Fully vested');
    expect(html).toContain('1d ago');

    const { container } = render(<StreamTimeline stream={streamAfterEnd} />);
    expect(container.textContent).toContain('Fully vested');
    expect(container.textContent).toContain('1d ago');
  });

  it('SSR and client render produce same initial state for active phase', () => {
    const streamAfterCliff: Stream = {
      ...baseStream,
      startTime: mockTime - 10 * 86400,
      cliffTime: mockTime - 5 * 86400,
      endTime: mockTime + 20 * 86400,
    };

    const html = renderToStaticMarkup(React.createElement(StreamTimeline, { stream: streamAfterCliff }));
    expect(html).toContain('Ends');
    expect(html).toContain('in 20d');

    const { container } = render(<StreamTimeline stream={streamAfterCliff} />);
    expect(container.textContent).toContain('Ends');
    expect(container.textContent).toContain('in 20d');
  });

  it('handles cancelled streams ignoring other properties', () => {
    const cancelledStream: Stream = {
      ...baseStream,
      cancelled: true,
      endTime: mockTime - 86400, // Would normally be "fully vested"
    };

    render(<StreamTimeline stream={cancelledStream} />);

    expect(
      screen.getByText('Cancelled - the unvested balance was refunded to the sender.'),
    ).toBeTruthy();
  });

  it('handles paused streams ignoring clock times', () => {
    const pausedStream: Stream = {
      ...baseStream,
      pausedAt: mockTime - 3600,
      cliffTime: mockTime - 86400, // Cliff would have passed
      endTime: mockTime + 86400, // But paused state takes precedence
    };

    render(<StreamTimeline stream={pausedStream} />);

    expect(screen.getByText('Paused - token accrual is temporarily suspended.')).toBeTruthy();
  });

  it('renders with no className or ariaLabel gracefully', () => {
    const { container } = render(<StreamTimeline stream={baseStream} />);

    const span = container.querySelector('span');
    expect(span).not.toBeNull();
    expect(span?.getAttribute('class')).toBeNull();
  });
});
