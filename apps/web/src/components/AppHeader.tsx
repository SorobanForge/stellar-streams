import React from 'react';
import { Header } from '@stellar-starter-kit/ui';
import { NetworkBadge } from './NetworkBadge';
import { ThemeToggle } from './theme/ThemeToggle';

/**
 * The shared header plus the dashboard's network badge and theme toggle. The
 * UI package cannot reach the app's environment or theme provider, so the
 * header exposes an `actions` slot and the app fills it here.
 */
export function AppHeader() {
  return (
    <Header
      actions={
        <>
          <NetworkBadge />
          <ThemeToggle />
        </>
      }
    />
  );
}

export default async function AppHeader() {
  const version = await getContractVersion();

  return <Header actions={<ThemeToggle />} />;
}
