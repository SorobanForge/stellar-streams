import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stream } from '@stellar-starter-kit/types';
import { StreamsClient } from '@stellar-starter-kit/sdk';
import StreamsDashboard from './page';
import * as wallets from '@stellar-starter-kit/wallets';

const SENDER = 'GSENDER1111111111111111111111111111111111111111111111111';
const RECIPIENT = 'GRECIPIENT222222222222222222222222222222222222222222222222';
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

const stream: Stream = {
  id: '1',
  sender: SENDER,
  recipient: RECIPIENT,
  token: TOKEN,
  totalAmount: '1000000000',
  withdrawn: '0',
  startTime: 1_700_000_000,
  endTime: 1_700_100_000,
  cliffTime: 1_700_000_000,
  cancelled: false,
  label: '',
  reference: '',
  pausedAt: null,
  totalPaused: 0,
};

vi.mock('@stellar-starter-kit/wallets', () => ({ useWallet: vi.fn() }));

vi.mock('@stellar-starter-kit/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar-starter-kit/hooks')>();
  return {
    ...actual,
    useStreams: vi.fn(() => ({
      streams: [],
      loading: false,
      loadingMore: false,
      hasMore: false,
      loadMore: vi.fn(),
      error: null,
      refresh: vi.fn(),
    })),
  };
});

vi.mock('next/dynamic', () => ({
  default: () => {
    return function MockDynamic({ kind, message }: { kind: string | null; message: string }) {
      if (!kind) return null;
      return (
        <div data-testid="notification-banner" data-kind={kind}>
          {message}
        </div>
      );
    };
  },
}));

vi.mock('../../components/AppHeader', () => ({ AppHeader: () => null }));

const searchParamsState = vi.hoisted(() => ({ current: 'id=1' }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(searchParamsState.current),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

function createFakeClient(cancel: () => Promise<{ hash: string }>) {
  const calls = { getStream: 0, cancel: 0 };
  const client = {
    getStream: vi.fn(async () => {
      calls.getStream += 1;
      return stream;
    }),
    claimable: vi.fn(async () => 0n),
    getTokenMetadata: vi.fn(async () => ({ contractId: TOKEN, decimals: 7, symbol: 'XLM' })),
    getConfig: vi.fn(async () => ({ admin: SENDER, treasury: SENDER, feeBps: 0 })),
    cancel: vi.fn(async (_id: string) => {
      calls.cancel += 1;
      return cancel();
    }),
  };
  return { client: client as unknown as StreamsClient, raw: client, calls };
}

async function openDashboard(client: StreamsClient) {
  render(<StreamsDashboard client={client} contractId="CTEST" />);
  await waitFor(() => {
    expect(screen.getByText('Stream #1')).toBeTruthy();
  });
}

describe('StreamsDashboard - cancel flow (#607)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsState.current = 'id=1';
    vi.mocked(wallets.useWallet).mockReturnValue({
      activeAddress: SENDER,
      isConnected: true,
      isConnecting: false,
      connect: vi.fn(),
      disconnect: vi.fn(),
      signTransaction: vi.fn(async () => 'signed-xdr'),
    } as unknown as ReturnType<typeof wallets.useWallet>);
  });

  it('calls the fake client once after confirming the cancel dialog', async () => {
    const { client, raw, calls } = createFakeClient(async () => ({ hash: 'tx-cancel-hash' }));
    await openDashboard(client);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));

    const dialog = screen.getByRole('dialog', { name: /cancel stream/i });
    expect(dialog).toBeTruthy();
    expect(raw.cancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /confirm cancel/i }));

    await waitFor(() => {
      expect(raw.cancel).toHaveBeenCalledWith('1');
      expect(screen.getByTestId('notification-banner').textContent).toMatch(
        /cancel submitted successfully/i,
      );
    });
    expect(calls.cancel).toBe(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows the contract error message when the cancel is rejected', async () => {
    const contractMessage = 'HostError: Error(Contract, #7): Stream already cancelled';
    const { client, raw } = createFakeClient(async () => {
      throw new Error(contractMessage);
    });
    await openDashboard(client);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm cancel/i }));

    await waitFor(() => {
      expect(screen.getByTestId('notification-banner').textContent).toContain(contractMessage);
    });
    expect(raw.cancel).toHaveBeenCalledTimes(1);
  });

  it('blocks a double submit while the confirm dialog request is pending', async () => {
    let resolveCancel: (value: { hash: string }) => void = () => {};
    const pending = new Promise<{ hash: string }>((resolve) => {
      resolveCancel = resolve;
    });
    const { client, raw } = createFakeClient(() => pending);
    await openDashboard(client);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    const confirm = screen.getByRole('button', { name: /confirm cancel/i });

    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(raw.cancel).toHaveBeenCalledTimes(1);
    expect((confirm as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolveCancel({ hash: 'tx-cancel-hash' });
      await pending;
    });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(raw.cancel).toHaveBeenCalledTimes(1);
  });

  it('dismisses the dialog with Keep stream or Escape without calling the client', async () => {
    const { client, raw } = createFakeClient(async () => ({ hash: 'tx-cancel-hash' }));
    await openDashboard(client);

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.getByRole('dialog', { name: /cancel stream/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /keep stream/i }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(raw.cancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
    expect(screen.getByRole('dialog', { name: /cancel stream/i })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(raw.cancel).not.toHaveBeenCalled();
  });
});
