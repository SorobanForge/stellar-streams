import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RecentEscrows, type RecentEscrowsSource } from './RecentEscrows';

const detailHref = (id: string) => `/escrow?id=${id}`;

function source(overrides: Partial<RecentEscrowsSource> = {}): RecentEscrowsSource {
  return {
    listRecentEscrowIds: vi.fn().mockResolvedValue([]),
    getEscrow: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

describe('RecentEscrows', () => {
  it('lists ids from events with their status, linking to the detail view', async () => {
    const client = source({
      listRecentEscrowIds: vi.fn().mockResolvedValue([7n, 3n]),
      getEscrow: vi.fn(
        async (id: bigint) => ({ status: id === 7n ? 'funded' : 'released' }) as never,
      ),
    });
    render(<RecentEscrows client={client} detailHref={detailHref} />);

    const link = await screen.findByRole('link', { name: 'Escrow #7' });
    expect(link.getAttribute('href')).toBe('/escrow?id=7');
    expect(screen.getByRole('link', { name: 'Escrow #3' }).getAttribute('href')).toBe(
      '/escrow?id=3',
    );
    expect(screen.getByTestId('escrow-status-7').textContent).toBe('funded');
    expect(screen.getByTestId('escrow-status-3').textContent).toBe('released');
  });

  it('renders an empty state', async () => {
    render(<RecentEscrows client={source()} detailHref={detailHref} />);
    expect(await screen.findByText(/No escrows were created/)).toBeTruthy();
  });

  it('renders an error state', async () => {
    const client = source({
      listRecentEscrowIds: vi.fn().mockRejectedValue(new Error('RPC down')),
    });
    render(<RecentEscrows client={client} detailHref={detailHref} />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('RPC down'));
  });
});
