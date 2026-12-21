import { describe, expect, it } from 'vitest';
import type { Stream } from '@stellar-starter-kit/types';
import {
  filterStreamsByStatus,
  getStreamStatusFilterLabel,
  matchesStreamStatusFilter,
  parseStreamStatusFilter,
} from './stream-status-filter';

const NOW = 1_700_000_000;

function makeStream(id: string, overrides: Partial<Stream> = {}): Stream {
  return {
    id,
    sender: 'GSENDER1111111111111111111111111111111111111111111111111',
    recipient: 'GRECIPIENT222222222222222222222222222222222222222222222222',
    token: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
    totalAmount: '1000000000',
    withdrawn: '0',
    startTime: NOW - 1_000,
    endTime: NOW + 1_000,
    cliffTime: NOW - 1_000,
    cancelled: false,
    label: '',
    reference: '',
    pausedAt: null,
    totalPaused: 0,
    ...overrides,
  };
}

const scheduled = makeStream('1', {
  startTime: NOW + 1_000,
  cliffTime: NOW + 1_000,
  endTime: NOW + 2_000,
});
const running = makeStream('2');
const completed = makeStream('3', {
  startTime: NOW - 2_000,
  cliffTime: NOW - 2_000,
  endTime: NOW - 1_000,
});
const cancelled = makeStream('4', { cancelled: true });

describe('parseStreamStatusFilter', () => {
  it('defaults to all for missing or empty values', () => {
    expect(parseStreamStatusFilter(null)).toBe('all');
    expect(parseStreamStatusFilter(undefined)).toBe('all');
    expect(parseStreamStatusFilter('')).toBe('all');
    expect(parseStreamStatusFilter('   ')).toBe('all');
  });

  it('accepts every supported filter', () => {
    for (const value of ['all', 'scheduled', 'running', 'cancelled', 'completed'] as const) {
      expect(parseStreamStatusFilter(value)).toBe(value);
    }
  });

  it('normalizes case and surrounding whitespace', () => {
    expect(parseStreamStatusFilter(' Running ')).toBe('running');
    expect(parseStreamStatusFilter('COMPLETED')).toBe('completed');
  });

  it('falls back to all for an unknown value', () => {
    expect(parseStreamStatusFilter('paused')).toBe('all');
    expect(parseStreamStatusFilter('nope')).toBe('all');
  });
});

describe('getStreamStatusFilterLabel', () => {
  it('returns the human label for each filter', () => {
    expect(getStreamStatusFilterLabel('all')).toBe('All');
    expect(getStreamStatusFilterLabel('scheduled')).toBe('Scheduled');
    expect(getStreamStatusFilterLabel('running')).toBe('Running');
    expect(getStreamStatusFilterLabel('cancelled')).toBe('Cancelled');
    expect(getStreamStatusFilterLabel('completed')).toBe('Completed');
  });
});

describe('matchesStreamStatusFilter', () => {
  it('matches every stream for the all filter', () => {
    for (const stream of [scheduled, running, completed, cancelled]) {
      expect(matchesStreamStatusFilter(stream, 'all', NOW)).toBe(true);
    }
  });

  it('maps the running filter to the contract streaming status', () => {
    expect(matchesStreamStatusFilter(running, 'running', NOW)).toBe(true);
    expect(matchesStreamStatusFilter(scheduled, 'running', NOW)).toBe(false);
    expect(matchesStreamStatusFilter(completed, 'running', NOW)).toBe(false);
    expect(matchesStreamStatusFilter(cancelled, 'running', NOW)).toBe(false);
  });

  it('matches scheduled, completed and cancelled streams', () => {
    expect(matchesStreamStatusFilter(scheduled, 'scheduled', NOW)).toBe(true);
    expect(matchesStreamStatusFilter(completed, 'completed', NOW)).toBe(true);
    expect(matchesStreamStatusFilter(cancelled, 'cancelled', NOW)).toBe(true);
    expect(matchesStreamStatusFilter(running, 'scheduled', NOW)).toBe(false);
    expect(matchesStreamStatusFilter(running, 'completed', NOW)).toBe(false);
    expect(matchesStreamStatusFilter(running, 'cancelled', NOW)).toBe(false);
  });
});

describe('filterStreamsByStatus', () => {
  const streams = [scheduled, running, completed, cancelled];

  it('returns the source list for the all filter', () => {
    expect(filterStreamsByStatus(streams, 'all', NOW)).toBe(streams);
  });

  it('returns only the streams that match the selected status', () => {
    expect(filterStreamsByStatus(streams, 'scheduled', NOW).map((s) => s.id)).toEqual(['1']);
    expect(filterStreamsByStatus(streams, 'running', NOW).map((s) => s.id)).toEqual(['2']);
    expect(filterStreamsByStatus(streams, 'completed', NOW).map((s) => s.id)).toEqual(['3']);
    expect(filterStreamsByStatus(streams, 'cancelled', NOW).map((s) => s.id)).toEqual(['4']);
  });

  it('returns an empty list when nothing matches', () => {
    expect(filterStreamsByStatus([running], 'completed', NOW)).toEqual([]);
  });
});
