import * as React from 'react';
import { cn } from './utils';

/** The networks with their own colour. Anything else gets the neutral style. */
export type KnownNetwork = 'local' | 'testnet' | 'mainnet';

export interface NetworkBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  /**
   * Which network the badge is for, used only to choose its colour. Matched
   * case-insensitively; `public` and `futurenet` are also recognised (as
   * mainnet and testnet). An unknown or missing network is neutral.
   */
  network?: string | null;
  /** The text shown, e.g. the app's configured network name. */
  children: React.ReactNode;
}

const networkClasses: Record<KnownNetwork | 'unknown', string> = {
  local: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  testnet: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  mainnet: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  unknown: 'border-slate-700 bg-slate-800/60 text-slate-300',
};

const aliases: Record<string, KnownNetwork> = {
  local: 'local',
  localnet: 'local',
  standalone: 'local',
  testnet: 'testnet',
  futurenet: 'testnet',
  mainnet: 'mainnet',
  public: 'mainnet',
  pubnet: 'mainnet',
};

/** Maps a network name onto its colour group, or `unknown`. */
export function networkTone(network: string | null | undefined): KnownNetwork | 'unknown' {
  if (!network) return 'unknown';
  return aliases[network.trim().toLowerCase()] ?? 'unknown';
}

/**
 * A small badge naming the network the app talks to, coloured per network so
 * mainnet is never mistaken for a test network.
 *
 * The caller supplies the text (`children`); `network` only picks the colour,
 * so the label can follow the app's own naming and translations.
 */
export function NetworkBadge({ network, children, className, ...props }: NetworkBadgeProps) {
  const tone = networkTone(network);
  return (
    <span
      {...props}
      data-network={tone}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
        networkClasses[tone],
        className,
      )}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}
