import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import RelativeTime from './RelativeTime';

describe('RelativeTime', () => {
  const mockTime = 1_700_000_000; // Fixed Unix timestamp in seconds

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(mockTime * 1000));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders server text on server render (pre-hydration markup)', () => {
    const targetTime = mockTime + 3 * 24 * 3600; // 3 days in future
    const serverText = 'in 3 days';

    const html = renderToStaticMarkup(
      React.createElement(RelativeTime, {
        targetSeconds: targetTime,
        serverText,
      }),
    );

    expect(html).toContain('in 3 days');
  });

  it('upgrades to relative time after mount', () => {
    const targetTime = mockTime + 2 * 3600; // 2 hours in future
    const serverText = 'in 2 hours';

    render(<RelativeTime targetSeconds={targetTime} serverText={serverText} />);

    // After mount/effect, component should show relative time.
    expect(screen.getByText('in 2h')).toBeTruthy();
  });

  it('renders past relative times correctly', () => {
    const targetTime = mockTime - 5 * 3600; // 5 hours in past
    const serverText = '5 hours ago';

    render(<RelativeTime targetSeconds={targetTime} serverText={serverText} />);

    expect(screen.getByText('5h ago')).toBeTruthy();
  });

  it('applies className prop to the span', () => {
    const targetTime = mockTime + 86400; // 1 day
    const className = 'text-sm text-muted-foreground';

    const { container } = render(
      <RelativeTime targetSeconds={targetTime} serverText="in 1 day" className={className} />,
    );

    const span = container.querySelector('span');
    expect(span).not.toBeNull();
    expect(span?.className).toContain('text-sm');
    expect(span?.className).toContain('text-muted-foreground');
  });

  it('applies aria-label prop', () => {
    const targetTime = mockTime + 3600;
    const ariaLabel = 'Time until deadline';

    render(
      <RelativeTime targetSeconds={targetTime} serverText="in 1 hour" ariaLabel={ariaLabel} />,
    );

    const span = screen.getByLabelText('Time until deadline');
    expect(span).toBeTruthy();
  });

  it('handles edge case: "just now"', () => {
    const targetTime = mockTime; // Same as now
    const serverText = 'just now';

    render(<RelativeTime targetSeconds={targetTime} serverText={serverText} />);

    expect(screen.getByText('just now')).toBeTruthy();
  });

  it('renders empty when serverText is not provided before upgrade is visible', () => {
    const targetTime = mockTime + 3600;

    // Server markup should be empty when no serverText is provided.
    const html = renderToStaticMarkup(
      React.createElement(RelativeTime, { targetSeconds: targetTime }),
    );
    expect(html).toContain('<span></span>');

    const { container } = render(<RelativeTime targetSeconds={targetTime} />);
    const span = container.querySelector('span');
    expect(span).not.toBeNull();
    // After mount it upgrades to the relative time.
    expect(span?.textContent).toBe('in 1h');
  });

  it('updates relative time when targetSeconds changes', () => {
    let targetTime = mockTime + 3600;
    const { rerender } = render(
      <RelativeTime targetSeconds={targetTime} serverText="in 1 hour" />,
    );

    expect(screen.getByText('in 1h')).toBeTruthy();

    // Update to a different target time
    targetTime = mockTime + 7200; // 2 hours
    rerender(<RelativeTime targetSeconds={targetTime} serverText="in 2 hours" />);

    expect(screen.getByText('in 2h')).toBeTruthy();
  });

  it('SSR and client render produce consistent initial state', () => {
    const targetTime = mockTime + 86400; // 1 day
    const serverText = 'in 1 day';

    // Simulate SSR by rendering without effects.
    const html = renderToStaticMarkup(
      React.createElement(RelativeTime, {
        targetSeconds: targetTime,
        serverText,
      }),
    );
    expect(html).toContain('in 1 day');

    // Client render upgrades after mount.
    const { container } = render(<RelativeTime targetSeconds={targetTime} serverText={serverText} />);
    expect(container.textContent).toContain('in 1d');
  });
});
