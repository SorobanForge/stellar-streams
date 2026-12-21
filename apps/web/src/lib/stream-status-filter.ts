import { getStreamMetrics, type Stream } from '@stellar-starter-kit/types';

/**
 * Options offered by the streams-table status filter. `running` is the
 * user-facing name for the contract's `streaming` status; `all` disables
 * filtering.
 */
export const STREAM_STATUS_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'running', label: 'Running' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'completed', label: 'Completed' },
] as const;

export type StreamStatusFilter = (typeof STREAM_STATUS_FILTERS)[number]['value'];

export const DEFAULT_STREAM_STATUS_FILTER: StreamStatusFilter = 'all';

const FILTER_VALUES = new Set<string>(STREAM_STATUS_FILTERS.map((option) => option.value));

/** Reads a filter value from a URL query parameter, falling back to `all`. */
export function parseStreamStatusFilter(raw: string | null | undefined): StreamStatusFilter {
  if (!raw) return DEFAULT_STREAM_STATUS_FILTER;
  const normalized = raw.trim().toLowerCase();
  return FILTER_VALUES.has(normalized)
    ? (normalized as StreamStatusFilter)
    : DEFAULT_STREAM_STATUS_FILTER;
}

/** Human label for a filter, used in counts and empty states. */
export function getStreamStatusFilterLabel(filter: StreamStatusFilter): string {
  return STREAM_STATUS_FILTERS.find((option) => option.value === filter)?.label ?? 'All';
}

/** Whether a stream matches the selected status at the given timestamp. */
export function matchesStreamStatusFilter(
  stream: Stream,
  filter: StreamStatusFilter,
  now: number,
): boolean {
  if (filter === 'all') return true;
  const status = getStreamMetrics(stream, now).status;
  if (filter === 'running') return status === 'streaming';
  return status === filter;
}

/** Filters a stream list without mutating the source array. */
export function filterStreamsByStatus(
  streams: readonly Stream[],
  filter: StreamStatusFilter,
  now: number,
): readonly Stream[] {
  if (filter === 'all') return streams;
  return streams.filter((stream) => matchesStreamStatusFilter(stream, filter, now));
}
