'use client';

import React from 'react';
import type { Network } from '@stellar-starter-kit/config';
import { environmentConfig } from '../lib/environment';

const STYLES: Record<Network, string> = {
  mainnet: 'border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-300',
  testnet: 'border-cyan-500/30 bg-cyan-500/10 text-cyan-800 dark:text-cyan-300',
  local: 'border-slate-500/30 bg-slate-500/10 text-slate-700 dark:text-slate-300',
};

const LABELS: Record<Network, string> = {
  mainnet: 'Mainnet',
  testnet: 'Testnet',
  local: 'Local',
};

/**
 * Shows the configured Stellar network so testnet funds are not mistaken for
 * mainnet funds. Reads the parsed environment, never `process.env` directly;
 * renders nothing when the configuration failed validation.
 */
export function NetworkBadge({ network = environmentConfig?.network }: { network?: Network }) {
  if (!network) return null;
  return (
    <span
      data-network={network}
      title={`Connected to Stellar ${LABELS[network]}`}
      aria-label={`Network: ${LABELS[network]}`}
      className={`inline-flex h-7 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-semibold tracking-wide whitespace-nowrap uppercase ${STYLES[network]}`}
    >
      {LABELS[network]}
    </span>
  );
}

export default NetworkBadge;
