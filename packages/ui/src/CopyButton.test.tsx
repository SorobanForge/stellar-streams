import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyButton } from './CopyButton';

const HASH = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

function stubClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

describe('CopyButton', () => {
  const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExecCommand = document.execCommand;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    Object.defineProperty(
      navigator,
      'clipboard',
      originalClipboard ?? { configurable: true, value: undefined },
    );
    document.execCommand = originalExecCommand;
  });

  it('shows a short confirmation after a successful copy, then returns to idle', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    const onCopy = vi.fn();
    render(<CopyButton value={HASH} label="transaction hash" onCopy={onCopy} resetMs={1500} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy transaction hash' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(writeText).toHaveBeenCalledWith(HASH);
    expect(onCopy).toHaveBeenCalledWith(HASH);
    expect(screen.getByText('Copied')).toBeTruthy();
    expect(screen.getByRole('button').getAttribute('data-state')).toBe('copied');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(screen.queryByText('Copied')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy transaction hash' })).toBeTruthy();
  });

  it('shows an error state, without throwing, when the clipboard rejects and there is no fallback', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new DOMException('Denied', 'NotAllowedError')));
    document.execCommand = vi.fn().mockReturnValue(false);
    const onCopyError = vi.fn();
    render(<CopyButton value={HASH} label="transaction hash" onCopyError={onCopyError} />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByRole('status').textContent).toBe('Copy failed');
    const button = screen.getByRole('button', { name: 'Could not copy transaction hash' });
    expect(button.getAttribute('data-state')).toBe('error');
    expect(onCopyError).toHaveBeenCalledWith(HASH);
    expect(screen.queryByText('Copied')).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('button').getAttribute('data-state')).toBe('idle');
  });

  it('falls back to execCommand when the Clipboard API rejects', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('insecure context')));
    const execCommand = vi.fn().mockReturnValue(true);
    document.execCommand = execCommand;
    render(<CopyButton value={HASH} label="transaction hash" />);

    await act(async () => {
      fireEvent.click(screen.getByRole('button'));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(screen.getByText('Copied')).toBeTruthy();
  });

  it('is disabled with nothing to copy', () => {
    render(<CopyButton value="" label="contract id" />);

    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });
});
