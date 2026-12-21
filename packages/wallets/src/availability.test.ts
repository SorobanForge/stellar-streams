import { describe, it, expect, vi, afterEach } from 'vitest';
import { filterAvailableAdapters, getAvailableWallets, type WalletType } from './WalletProvider';
import type { WalletAdapter } from './adapters/adapter';

function makeAdapter(id: WalletType, isAvailable: () => Promise<boolean>): WalletAdapter {
  return {
    id,
    name: id,
    isAvailable,
    connect: async () => 'GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H',
    getPublicKey: async () => 'GAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQDZ7H',
    signTransaction: async (xdr) => xdr,
  };
}

describe('wallet availability filtering', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps an adapter whose availability check returns true', async () => {
    const available = makeAdapter('watch', async () => true);

    await expect(filterAvailableAdapters([available])).resolves.toEqual([available]);
  });

  it('drops an adapter whose availability check returns false', async () => {
    const unavailable = makeAdapter('rabe', async () => false);

    await expect(filterAvailableAdapters([unavailable])).resolves.toEqual([]);
  });

  it('drops an adapter whose availability check throws without hiding usable wallets', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = makeAdapter('freighter', async () => {
      throw new Error('extension probe failed');
    });
    const available = makeAdapter('watch', async () => true);

    await expect(filterAvailableAdapters([broken, available])).resolves.toEqual([available]);
    expect(warn).toHaveBeenCalledWith(
      'Wallet availability check failed for freighter:',
      expect.any(Error),
    );
  });

  it('filters the provider registry with isAvailable() and keeps usable wallets', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loaders: Record<WalletType, () => Promise<WalletAdapter>> = {
      watch: async () => makeAdapter('watch', async () => true),
      freighter: async () => makeAdapter('freighter', async () => true),
      albedo: async () => makeAdapter('albedo', async () => false),
      rabe: async () =>
        makeAdapter('rabe', async () => {
          throw new Error('probe failed');
        }),
      hana: async () => {
        throw new Error('adapter chunk failed to load');
      },
      ledger: async () => makeAdapter('ledger', async () => false),
      xbull: async () => makeAdapter('xbull', async () => true),
    };

    await expect(getAvailableWallets(loaders)).resolves.toEqual(['watch', 'freighter', 'xbull']);
    expect(warn).toHaveBeenCalledWith('Wallet adapter failed to load for hana:', expect.any(Error));
  });
});
