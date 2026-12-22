import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NetworkBadge } from './NetworkBadge';
import { environmentConfig } from '../lib/environment';

describe('NetworkBadge', () => {
  it('defaults to the parsed environment network', () => {
    render(<NetworkBadge />);
    const badge = screen.getByLabelText(/^Network:/);
    expect(badge.getAttribute('data-network')).toBe(environmentConfig?.network);
  });

  it('uses a distinct warning colour on mainnet', () => {
    const { rerender } = render(<NetworkBadge network="mainnet" />);
    const mainnet = screen.getByLabelText('Network: Mainnet').className;
    expect(mainnet).toContain('amber');

    rerender(<NetworkBadge network="testnet" />);
    const testnet = screen.getByLabelText('Network: Testnet').className;
    expect(testnet).not.toContain('amber');
  });
});
