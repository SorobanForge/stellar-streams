import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NetworkBadge, networkTone } from './NetworkBadge';

describe('NetworkBadge', () => {
  it('gives local, testnet and mainnet each a distinct style', () => {
    render(
      <>
        <NetworkBadge network="local">Local</NetworkBadge>
        <NetworkBadge network="testnet">Testnet</NetworkBadge>
        <NetworkBadge network="mainnet">Mainnet</NetworkBadge>
      </>,
    );

    const classes = ['Local', 'Testnet', 'Mainnet'].map((text) => screen.getByText(text).className);
    expect(new Set(classes).size).toBe(3);
    expect(screen.getByText('Local').getAttribute('data-network')).toBe('local');
    expect(screen.getByText('Testnet').getAttribute('data-network')).toBe('testnet');
    expect(screen.getByText('Mainnet').getAttribute('data-network')).toBe('mainnet');
  });

  it('falls back to a neutral badge for an unknown or missing network', () => {
    render(
      <>
        <NetworkBadge network="devnet-7">Devnet 7</NetworkBadge>
        <NetworkBadge>No network</NetworkBadge>
      </>,
    );

    expect(screen.getByText('Devnet 7').getAttribute('data-network')).toBe('unknown');
    expect(screen.getByText('No network').getAttribute('data-network')).toBe('unknown');
    expect(screen.getByText('Devnet 7').className).toBe(screen.getByText('No network').className);
  });

  it('shows the text the caller passes, not a name from a table', () => {
    render(<NetworkBadge network="mainnet">Stellar Public Network</NetworkBadge>);

    expect(screen.getByText('Stellar Public Network')).toBeTruthy();
    expect(screen.queryByText(/mainnet/i)).toBeNull();
  });

  it('matches network names case-insensitively and knows the common aliases', () => {
    expect(networkTone('TESTNET')).toBe('testnet');
    expect(networkTone(' Public ')).toBe('mainnet');
    expect(networkTone('futurenet')).toBe('testnet');
    expect(networkTone('standalone')).toBe('local');
    expect(networkTone('')).toBe('unknown');
  });
});
