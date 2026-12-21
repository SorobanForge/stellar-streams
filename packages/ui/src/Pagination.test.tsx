import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Pagination } from './Pagination';

describe('Pagination', () => {
  it('renders previous, next and the page label inside a named nav', () => {
    render(<Pagination onPrevious={() => {}} onNext={() => {}} label="Page 2" />);

    expect(screen.getByRole('navigation', { name: 'Pagination' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Previous page' }).textContent).toBe('Previous');
    expect(screen.getByRole('button', { name: 'Next page' }).textContent).toBe('Next');
    expect(screen.getByText('Page 2').getAttribute('aria-live')).toBe('polite');
  });

  it('calls each handler when its button is clicked', () => {
    const onPrevious = vi.fn();
    const onNext = vi.fn();
    render(<Pagination onPrevious={onPrevious} onNext={onNext} />);

    fireEvent.click(screen.getByRole('button', { name: 'Previous page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));

    expect(onPrevious).toHaveBeenCalledTimes(1);
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('disables a button whose handler is absent', () => {
    render(<Pagination onNext={() => {}} label="Page 1" />);

    expect(
      (screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('keeps focus on the enabled buttons only', () => {
    render(<Pagination onNext={() => {}} />);
    const previous = screen.getByRole('button', { name: 'Previous page' });
    const next = screen.getByRole('button', { name: 'Next page' });

    next.focus();
    expect(document.activeElement).toBe(next);
    previous.focus();
    // A disabled button cannot take focus, so it never traps the keyboard.
    expect(document.activeElement).not.toBe(previous);
  });

  it('accepts custom labels and a custom landmark name', () => {
    render(
      <Pagination
        aria-label="Stream pages"
        onPrevious={() => {}}
        previousLabel="‹"
        previousAriaLabel="Newer streams"
        nextLabel="›"
        nextAriaLabel="Older streams"
      />,
    );

    expect(screen.getByRole('navigation', { name: 'Stream pages' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Newer streams' }).textContent).toBe('‹');
    expect(screen.getByRole('button', { name: 'Older streams' })).toBeTruthy();
  });
});
