import type { Metadata } from 'next';
import './globals.css';

import { ToastProvider } from '@stellar-starter-kit/ui';
import { WalletProvider } from '@stellar-starter-kit/wallets';
import { ThemeProvider } from '../components/theme/ThemeProvider';
import { THEME_INIT_SCRIPT} from '../lib/theme';

export const metadata: Metadata = {
  title: 'Stellar Streams',
  description:
    'Open-source payment streaming, vesting, and splits protocol for Stellar and Soroban.',
};

async function getContractVersion(): Promise<string> {
  try {
    const response = await fetch('/api/contract-version', {
      cache: 'no-store',
    });
    if (!response.ok) {
      return 'unknown';
    }
    const data = (await response.json()) as { version?: string } | null;
    return data?.version || 'unknown';
  } catch {
    return 'unknown';
  }
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const contractVersion = await getContractVersion();

  return (
    // The inline script sets `class` and `data-theme` on <html> before React
    // hydrates, so the server markup cannot match that attribute -- the
    // mismatch is intentional and suppressed here.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Must run before first paint to avoid a flash of the wrong theme. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT}} />
      </head>
      <body className="antialiased">
        <ThemeProvider>
          {/* WalletProvider must stay in the root layout, above the routed
              children: moving it into a page/layout below the router outlet
              remounts it on navigation and resets the wallet session. */}
          <WalletProvider>
            <ToastProvider>{children}</ToastProvider>
          </WalletProvider>
        </ThemeProvider>
        <footer className="px-4 py-2 text-sm text-muted-foreground">
          Contract version: {contractVersion}
        </footer>
      </body>
    </html>
  );
}
