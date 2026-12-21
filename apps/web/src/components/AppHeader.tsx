import React from 'react';
import { Header } from '@stellar-starter-kit/ui';
import { ThemeToggle } from './theme/ThemeToggle';

export async function getContractVersion(): Promise<string> {
  const response = await fetch('/api/contract-version', { cache: 'no-store' });
  if (!response.ok) {
    return 'unknown';
  }
  const data = (await response.json()) as { version?: string };
  return data.version ?? 'unknown';
}

export default async function AppHeader() {
  const version = await getContractVersion();

  return <Header actions={<ThemeToggle />} />;
}
