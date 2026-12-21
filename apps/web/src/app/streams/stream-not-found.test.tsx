import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamsClient } from '@stellar-starter-kit/sdk';
import StreamsDashboard from './page';
import * as wallets from '@stellar-starter-kit/wallets';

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

vi.mock('next/dynamic', () => ({ default: () => () => null }));
vi.mock('../../components/AppHeader', () => ({ AppHeader: () => null }));

const searchParamsState = vi.hoisted(() => ({ current: '' }));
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

class ErrorBoundary extends React.Component<
  { children: React.ReactNode; onError: () => void },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    this.props.onError();
  }
  render() {
    if (this.state.failed) return <div data-testid="error-boundary">Error boundary</div>;
    return this.props.children;
  }
}

function fakeClient(getStream: () => Promise<null>) {
  return {
    getStream: vi.fn(getStream),
    claimable: vi.fn(async () => 0n),
    getTokenMetadata: vi.fn(async () => ({ contractId: 'C', decimals: 7, symbol: 'XLM' })),
    getConfig: vi.fn(async () => ({ admin: 'G', treasury: 'G', feeBps: 0 })),
  } as unknown as StreamsClient;
}

describe('StreamsDashboard - unknown stream id (#608)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsState.current = '';
    vi.mocked(wallets.useWallet).mockReturnValue({
      activeAddress: null,
      isConnected: false,
      isConnecting: false,
      connect: vi.fn(),
      disconnect: vi.fn(),
      signTransaction: vi.fn(),
    } as unknown as ReturnType<typeof wallets.useWallet>);
  });

  it('renders a not-found page with the requested id and a back link', async () => {
    const onError = vi.fn();
    const client = fakeClient(async () => null);
    searchParamsState.current = 'id=4242';

    render(
      <ErrorBoundary onError={onError}>
        <StreamsDashboard client={client} contractId="CTEST" />
      </ErrorBoundary>,
    );

    await waitFor(() => {
      expect(screen.getByText(/No stream with id/i)).toBeTruthy();
    });
    expect(screen.getAllByText(/#4242/).length).toBeGreaterThan(0);
    const back = screen.getByRole('link', { name: /back to streams/i });
    expect(back.getAttribute('href')).toBe('/streams');
    expect(screen.queryByTestId('error-boundary')).toBeNull();
    expect(screen.queryByText(/No streams found for this address/i)).toBeNull();
    expect(onError).not.toHaveBeenCalled();
  });

  it('rejects a malformed id before calling the client', async () => {
    const client = fakeClient(async () => null);
    searchParamsState.current = 'id=not-a-stream';

    render(<StreamsDashboard client={client} contractId="CTEST" />);

    await waitFor(() => {
      expect(screen.getByText(/invalid stream id/i)).toBeTruthy();
    });
    expect(client.getStream).not.toHaveBeenCalled();
    expect(screen.queryByText(/No stream with id/i)).toBeNull();
  });
});
