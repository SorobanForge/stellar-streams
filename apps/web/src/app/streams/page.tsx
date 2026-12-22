'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import {
  ArrowLeft,
  Loader2,
  AlertCircle,
  ExternalLink,
  Droplets,
  Ban,
  Search,
  Wallet,
  Download,
  Inbox,
  History,
  Pause,
  Play,
  ChevronDown,
  MinusCircle,
  PlusCircle,
} from 'lucide-react';
import { useWallet, WALLET_PROVIDER_OPTIONS, type WalletType } from '@stellar-starter-kit/wallets';
import { StreamsClient, type TokenMetadata } from '@stellar-starter-kit/sdk';
import {
  Button,
  DataTable,
  Footer,
  Input,
  Modal,
  ProgressBar,
  Select,
  Skeleton,
  StatusBadge,
  type DataTableColumn,
} from '@stellar-starter-kit/ui';

import { AppHeader } from '../../components/AppHeader';
import {
  useCancelStream,
  useCreateStream,
  usePauseStream,
  useReduceStream,
  useResumeStream,
  useStreams,
  useTopUpStream,
  useWithdrawStream,
} from '@stellar-starter-kit/hooks';
import {
  asContractId,
  getStreamMetrics,
  type ContractId,
  type Stream,
} from '@stellar-starter-kit/types';
import {
  formatAddress,
  parseTokenAmount,
  computeClaimable,
  computeProtocolFee,
  formatBps,
  formatDuration,
  formatRelativeTime,
  formatTokenAmount,
} from '@stellar-starter-kit/utils';
import type { EnvironmentConfig } from '@stellar-starter-kit/config';
import { environmentConfig, environmentErrors } from '../../lib/environment';
import ConfigurationError from '../../components/ConfigurationError';
import { VestingChart } from '../../components/VestingChart';
import CopyButton from '../../components/CopyButton';
import { StreamNotFound } from '../../components/StreamNotFound';
import { REPO_URL } from '../../lib/constants';
import {
  describeStreamActionError,
  parsePositiveTokenAmount,
  validateReduceTotal,
  validateTopUpAmount,
} from '../../lib/stream-actions';
import {
  clearRecentStreams,
  readRecentStreams,
  rememberRecentStream,
} from '../../lib/stream-history';
import { validateStreamSchedule } from '../../lib/stream-schedule-validation';
import {
  getStreamDurationSeconds,
  getStreamCliffSeconds,
  validateStreamInput,
} from '../../lib/stream-validation';
import { downloadCsv, exportStreamsToCsv, getStreamsCsvFilename } from '../../lib/stream-csv';
import { formatStreamAmount } from '../../lib/stream-amount';
import { parseStreamLookupId } from '../../lib/stream-lookup';
import {
  filterStreamsByStatus,
  getStreamStatusFilterLabel,
  parseStreamStatusFilter,
  STREAM_STATUS_FILTERS,
  type StreamStatusFilter,
} from '../../lib/stream-status-filter';
import { buildStreamShareUrl } from '../../lib/stream-share';

// framer-motion stays out of the initial route bundle; the banner only loads
// when an error/success message is shown.
const NotificationBanner = dynamic(() => import('../../components/NotificationBanner'), {
  ssr: false,
});

/** One-line vesting timeline for the inspected stream, expressed in relative time. */
function streamTimeline(stream: Stream, nowSeconds: number): string {
  if (stream.cancelled) {
    return 'Cancelled - the unvested balance was refunded to the sender.';
  }
  if (stream.pausedAt != null) {
    return 'Paused - token accrual is temporarily suspended.';
  }
  if (nowSeconds < stream.cliffTime) {
    return `Cliff ends ${formatRelativeTime(stream.cliffTime, nowSeconds)}`;
  }
  if (nowSeconds >= stream.endTime) {
    return `Fully vested ${formatRelativeTime(stream.endTime, nowSeconds)}`;
  }
  return `Ends ${formatRelativeTime(stream.endTime, nowSeconds)}`;
}

export interface StreamsDashboardProps {
  contractId?: string;
  initialStreams?: Stream[];
  config?: EnvironmentConfig;
  /** Optional client override, used by tests to inject an in-memory fake. */
  client?: StreamsClient;
}

/**
 * Route entry point: validates the environment once, then renders the
 * dashboard. A failed validation is shown instead of mounting the page, so no
 * client is ever built from the Testnet defaults by accident.
 */
export default function StreamsDashboardPage({
  contractId,
  initialStreams,
  config: propConfig,
  client,
}: StreamsDashboardProps = {}) {
  const config = propConfig ?? environmentConfig;
  if (!config) {
    return <ConfigurationError errors={environmentErrors} />;
  }
  // `useSearchParams` (the `?id=` shared-link lookup) needs a Suspense
  // boundary so the rest of the route can still prerender.
  return (
    <Suspense fallback={null}>
      <StreamsDashboard
        config={config}
        contractId={contractId}
        initialStreams={initialStreams}
        client={client}
      />
    </Suspense>
  );
}

export function StreamsDashboard({
  config,
  contractId: overrideContractId,
  initialStreams,
  client: injectedClient,
}: {
  config: EnvironmentConfig;
  contractId?: string;
  initialStreams?: Stream[];
  client?: StreamsClient;
}) {
  const {
    sorobanRpcUrl,
    networkPassphrase,
    streamContractId,
    tokenContractId,
    expertUrl,
    network,
  } = config;
  const activeContractId =
    overrideContractId !== undefined
      ? overrideContractId
      : (process.env.NEXT_PUBLIC_STREAM_CONTRACT_ID ?? streamContractId ?? '');
  const isContractConfigured = activeContractId.length > 0;

  const { activeAddress, isConnected, isConnecting, connect, disconnect, signTransaction } =
    useWallet();

  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [lastTxHash, setLastTxHash] = useState<string | null>(null);

  // Create form.
  const [recipient, setRecipient] = useState('');
  const [token, setToken] = useState(tokenContractId);
  const [amount, setAmount] = useState('100');
  const [durationDays, setDurationDays] = useState('30');
  const [cliffDays, setCliffDays] = useState('0');

  // Lookup.
  const [lookupId, setLookupId] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useState<string[]>([]);
  const [stream, setStream] = useState<Stream | null>(null);
  const [missingStreamId, setMissingStreamId] = useState<string | null>(null);
  const [contractClaimable, setContractClaimable] = useState<bigint>(0n);
  const [streamToken, setStreamToken] = useState<TokenMetadata | null>(null);
  const [loadingStream, setLoadingStream] = useState(false);
  const [feeBps, setFeeBps] = useState<number | null>(null);

  // Sender adjustments.
  const [topUpAmount, setTopUpAmount] = useState('');
  const [reduceTotal, setReduceTotal] = useState('');

  // localStorage is only available after mount; reading during render would
  // produce a hydration mismatch (and throw during SSR).
  useEffect(() => {
    setRecentIds(readRecentStreams(network));
  }, [network]);

  const client = useMemo(
    () =>
      injectedClient ??
      new StreamsClient({
        contractId: activeContractId,
        rpcUrl: sorobanRpcUrl,
        networkPassphrase,
        publicKey: activeAddress ?? undefined,
        signTransaction: async (xdr: string) => signTransaction(xdr),
      }),
    [
      injectedClient,
      activeAddress,
      signTransaction,
      activeContractId,
      sorobanRpcUrl,
      networkPassphrase,
    ],
  );

  const {
    streams: listedStreams,
    loading: listingLoading,
    loadingMore,
    hasMore,
    loadMore,
  } = useStreams(client, activeAddress);

  const loadedStreams = initialStreams ?? listedStreams;

  const handleExportCsv = useCallback(() => {
    if (!loadedStreams.length || !activeAddress) return;
    const csv = exportStreamsToCsv(loadedStreams);
    const filename = getStreamsCsvFilename(network, activeAddress);
    downloadCsv(filename, csv);
  }, [loadedStreams, activeAddress, network]);

  const notify = useCallback((kind: 'success' | 'error', message: string, txHash?: string) => {
    if (kind === 'success') {
      setSuccess(message);
      setError(null);
      setLastTxHash(txHash ?? null);
    } else {
      setError(message);
      setSuccess(null);
      setLastTxHash(null);
    }
  }, []);

  const handleConnect = useCallback(
    (provider: WalletType) => {
      setPickerOpen(false);
      connect(provider).catch((err: unknown) => {
        notify('error', err instanceof Error ? err.message : 'Could not connect to the wallet.');
      });
    },
    [connect, notify],
  );

  const formErrors = useMemo(
    () =>
      validateStreamInput({
        recipient,
        token,
        amount,
        durationDays,
        cliffDays,
      }),
    [amount, cliffDays, durationDays, recipient, token],
  );
  const isFormValid = Object.keys(formErrors).length === 0;

  const loadStream = useCallback(
    async (id: string) => {
      if (!id) return;
      setLoadingStream(true);
      setMissingStreamId(null);
      try {
        const found = await client.getStream(id);
        if (!found) {
          setStream(null);
          setContractClaimable(0n);
          setStreamToken(null);
          setMissingStreamId(id);
          return;
        }
        setStream(found);
        setContractClaimable(await client.claimable(id).catch(() => 0n));
        // Amounts are in the token's smallest unit; read its decimals to display them.
        setStreamToken(await client.getTokenMetadata(asContractId(found.token)).catch(() => null));
        // Fetch protocol config for feeBps
        const config = await client.getConfig().catch(() => null);
        setFeeBps(config ? config.feeBps : 0);
        setRecentIds(rememberRecentStream(network, found.id));
      } catch (err: unknown) {
        notify('error', err instanceof Error ? err.message : 'Failed to load stream.');
      } finally {
        setLoadingStream(false);
      }
    },
    [client, notify, network],
  );

  // Validates before querying: an invalid id is a message under the form,
  // never a contract call. A valid lookup also writes `?id=` into the URL
  // (without a navigation) so the address bar is a shareable link.
  const handleLookup = useCallback(
    (raw: string) => {
      const parsed = parseStreamLookupId(raw);
      if (!parsed.ok) {
        setLookupError(parsed.error);
        return;
      }
      setLookupError(null);
      setMissingStreamId(null);
      setLookupId(parsed.id);
      if (typeof window !== 'undefined') {
        const url = new URL(window.location.href);
        url.searchParams.set('id', parsed.id);
        window.history.replaceState(null, '', url);
      }
      void loadStream(parsed.id);
    },
    [loadStream],
  );

  // A shared link (`/streams?id=123`) opens that stream on first render.
  // Each distinct parameter value is handled once, so wallet/client changes
  // re-rendering the page do not refetch, and the form's own URL sync above
  // does not loop back into a second load.
  const searchParams = useSearchParams();
  const urlId = searchParams.get('id');

  // The status filter lives in `?status=` so a filtered table survives a
  // refresh and can be shared. The value is also held in state because the
  // URL is updated with `history.replaceState` (no navigation).
  const urlStatus = searchParams.get('status');
  const [statusFilter, setStatusFilter] = useState<StreamStatusFilter>(() =>
    parseStreamStatusFilter(urlStatus),
  );
  useEffect(() => {
    setStatusFilter(parseStreamStatusFilter(urlStatus));
  }, [urlStatus]);

  const handleStatusFilterChange = useCallback((next: StreamStatusFilter) => {
    setStatusFilter(next);
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    if (next === 'all') url.searchParams.delete('status');
    else url.searchParams.set('status', next);
    window.history.replaceState(null, '', url);
  }, []);

  const handledUrlId = useRef<string | null>(null);
  useEffect(() => {
    if (urlId === null || handledUrlId.current === urlId) return;
    handledUrlId.current = urlId;
    setLookupId(urlId);
    const parsed = parseStreamLookupId(urlId);
    if (!parsed.ok) {
      setLookupError(parsed.error);
      return;
    }
    setLookupError(null);
    setMissingStreamId(null);
    setLookupId(parsed.id);
    if (isContractConfigured) void loadStream(parsed.id);
  }, [urlId, isContractConfigured, loadStream]);

  // The mutation hooks own the pending/error/hash state that used to be
  // hand-rolled here, and refresh the inspected stream once a write confirms.
  const createStream = useCreateStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Stream created. Tx ${formatAddress(hash, 6)}`, hash);
      setRecipient('');
    },
    onError: (message) => notify('error', message),
  });

  const withdrawStream = useWithdrawStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Withdraw submitted successfully. Tx ${formatAddress(hash, 6)}`, hash);
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  const cancelStream = useCancelStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Cancel submitted successfully. Tx ${formatAddress(hash, 6)}`, hash);
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  const pauseStream = usePauseStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Pause submitted successfully. Tx ${formatAddress(hash, 6)}`, hash);
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  const resumeStream = useResumeStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Resume submitted successfully. Tx ${formatAddress(hash, 6)}`, hash);
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  const topUpStream = useTopUpStream(client, {
    onSuccess: ({ hash }) => {
      notify('success', `Top-up confirmed. Tx ${formatAddress(hash, 6)}`, hash);
      setTopUpAmount('');
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  const reduceStream = useReduceStream(client, {
    onSuccess: ({ hash }) => {
      notify(
        'success',
        `Stream reduced and the difference refunded. Tx ${formatAddress(hash, 6)}`,
        hash,
      );
      setReduceTotal('');
      if (stream) void loadStream(stream.id);
    },
    onError: (message) => notify('error', message),
  });

  // One mutation per hook instance is allowed at a time; `busy` mirrors that for
  // the buttons that must not start a second write.
  const busy =
    createStream.status === 'pending' ||
    withdrawStream.status === 'pending' ||
    cancelStream.status === 'pending' ||
    pauseStream.status === 'pending' ||
    resumeStream.status === 'pending' ||
    topUpStream.status === 'pending' ||
    reduceStream.status === 'pending';

  const [reviewAction, setReviewAction] = useState<
    | {
        type: 'create';
        recipient: string;
        amount: string;
        token: string;
        startTime: number;
        endTime: number;
        cliffTime: number;
        decimals: number;
      }
    | {
        type: 'withdraw';
        streamId: string;
        recipient: string;
        amount: string;
        gross: string;
        fee: string;
      }
    | { type: 'cancel'; streamId: string; recipient: string; amount: string }
    | null
  >(null);
  const reviewInFlight = useRef(false);

  const runWithdraw = () => {
    if (!stream) return;
    setReviewAction({
      type: 'withdraw',
      streamId: stream.id,
      recipient: stream.recipient,
      amount: formatAmount(netAmount),
      gross: formatAmount(claimable),
      fee: formatAmount(feeAmount),
    });
  };

  const runCancel = () => {
    if (!stream) return;
    setReviewAction({
      type: 'cancel',
      streamId: stream.id,
      recipient: stream.sender,
      amount: formatAmount(
        BigInt(stream.totalAmount) > BigInt(stream.withdrawn) + claimable
          ? BigInt(stream.totalAmount) - BigInt(stream.withdrawn) - claimable
          : 0n,
      ),
    });
  };

  const confirmReviewAction = async () => {
    if (!reviewAction || reviewInFlight.current) return;
    reviewInFlight.current = true;
    try {
      let result: { hash: string } | null = null;
      if (reviewAction.type === 'create') {
        if (!activeAddress) {
          notify('error', 'Connect a wallet to create a stream.');
          return;
        }
        result = await createStream.mutate({
          sender: activeAddress as ContractId,
          recipient: reviewAction.recipient as ContractId,
          token: reviewAction.token as ContractId,
          amount: parseTokenAmount(reviewAction.amount, reviewAction.decimals).toString(),
          startTime: reviewAction.startTime,
          endTime: reviewAction.endTime,
          cliffTime: reviewAction.cliffTime,
        });
      } else if (reviewAction.type === 'withdraw') {
        result = await withdrawStream.mutate(reviewAction.streamId);
      } else {
        result = await cancelStream.mutate(reviewAction.streamId);
      }
      if (result) setReviewAction(null);
    } finally {
      reviewInFlight.current = false;
    }
  };

  const runPause = () => {
    if (!stream) return;
    void pauseStream.mutate(stream.id);
  };

  const runResume = () => {
    if (!stream) return;
    void resumeStream.mutate(stream.id);
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isConnected || !activeAddress) {
      notify('error', 'Connect a wallet to create a stream.');
      return;
    }
    if (!isContractConfigured) {
      notify('error', 'No stream contract configured. Set NEXT_PUBLIC_STREAM_CONTRACT_ID.');
      return;
    }

    if (!isFormValid) {
      notify('error', 'Fix the highlighted stream details before submitting.');
      return;
    }

    setError(null);
    setSuccess(null);
    try {
      const now = Math.floor(Date.now() / 1000);
      const startTime = now;
      const endTime = now + getStreamDurationSeconds(durationDays);
      const cliffTime = now + getStreamCliffSeconds(cliffDays);

      // Guard the exact timestamps the contract will see, in addition to the
      // day-based form checks above.
      const scheduleErrors = validateStreamSchedule({ startTime, endTime, cliffTime }, now);
      const scheduleProblem = Object.values(scheduleErrors)[0];
      if (scheduleProblem) {
        notify('error', scheduleProblem);
        return;
      }

      const { decimals } = await client.getTokenMetadata(token.trim() as ContractId);
      setReviewAction({
        type: 'create',
        recipient: recipient.trim(),
        token: token.trim() as ContractId,
        amount: amount.trim(),
        startTime,
        endTime,
        cliffTime,
        decimals,
      });
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create stream.');
    }
  };

  // Amounts use the token's own decimals and symbol, read alongside the stream.
  // A failed SEP-41 metadata read shows the raw base-unit value instead of
  // assuming 7 decimals, and never blanks the view.
  const formatAmount = (raw: bigint | string) => {
    const formatted = formatStreamAmount(raw, streamToken);
    if (formatted.isFallback) return `${formatted.value} (base units)`;
    return `${formatted.value} ${formatted.symbol}`;
  };

  const nowSeconds = Math.floor(Date.now() / 1000);
  const streamMetrics = stream ? getStreamMetrics(stream, nowSeconds) : null;
  const isPaused = Boolean(stream && stream.pausedAt != null);
  const isSender = Boolean(activeAddress && stream && activeAddress === stream.sender);
  const status = isPaused ? 'paused' : (streamMetrics?.status ?? null);
  const progress = streamMetrics?.progressBps ?? 0;
  const currentPauseDuration = stream?.pausedAt ? Math.max(0, nowSeconds - stream.pausedAt) : 0;
  const accumulatedPauseSeconds = (stream?.totalPaused ?? 0) + currentPauseDuration;
  // Net/fee math mirrors the contract's `withdraw` exactly; keep these in
  // sync with contracts/stream/src/lib.rs (see computeClaimable/computeProtocolFee
  // in packages/utils).
  const claimable = stream ? computeClaimable(stream, nowSeconds) : contractClaimable;
  const feeAmount = computeProtocolFee(claimable, feeBps ?? 0);
  const netAmount = claimable - feeAmount;

  const streamShareUrl = stream
    ? buildStreamShareUrl(
        stream.id,
        typeof window !== 'undefined' ? window.location.origin : undefined,
      )
    : '';
  const filteredStreams = filterStreamsByStatus(loadedStreams, statusFilter, nowSeconds);
  const isStatusFilterActive = statusFilter !== 'all';
  const statusFilterLabel = getStreamStatusFilterLabel(statusFilter);

  const streamStatus = (item: Stream) =>
    item.cancelled ? 'cancelled' : getStreamMetrics(item, nowSeconds).status;

  const streamDecimals = streamToken?.decimals ?? 7;
  const currentTotal = stream ? BigInt(stream.totalAmount) : 0n;
  const topUpValidation = topUpAmount ? validateTopUpAmount(topUpAmount, streamDecimals) : null;
  const reduceValidation = reduceTotal
    ? validateReduceTotal(reduceTotal, currentTotal, streamDecimals)
    : null;
  const topUpError = describeStreamActionError(topUpStream.error, topUpStream.errorCode);
  const reduceError = describeStreamActionError(reduceStream.error, reduceStream.errorCode);

  const handleTopUp = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!stream) return;
    const problem = validateTopUpAmount(topUpAmount, streamDecimals);
    if (problem) {
      notify('error', problem);
      return;
    }
    const parsedAmount = parsePositiveTokenAmount(topUpAmount, streamDecimals);
    if (parsedAmount === null) return;
    setError(null);
    setSuccess(null);
    await topUpStream.mutate({ id: stream.id, amount: parsedAmount });
  };

  const handleReduce = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!stream) return;
    const problem = validateReduceTotal(reduceTotal, currentTotal, streamDecimals);
    if (problem) {
      notify('error', problem);
      return;
    }
    const newTotal = parsePositiveTokenAmount(reduceTotal, streamDecimals);
    if (newTotal === null) return;
    setError(null);
    setSuccess(null);
    await reduceStream.mutate({ id: stream.id, newTotal });
  };

  const handleClearHistory = () => {
    clearRecentStreams(network);
    setRecentIds([]);
  };

  // Column order and formatting preserve the bespoke table this replaced.
  // Amounts stay in XLM (7 decimals) as before; the base-unit listing lives in
  // the recipient inbox.
  if (missingStreamId !== null) {
    return <StreamNotFound id={missingStreamId} />;
  }

  const streamColumns: DataTableColumn<Stream>[] = [
    {
      id: 'id',
      header: 'ID',
      sortable: true,
      sortValue: (item) => item.id,
      cell: (item) => <span className="font-semibold text-white">#{item.id}</span>,
    },
    {
      id: 'recipient',
      header: 'Recipient',
      cell: (item) => (
        <div className="flex items-center gap-2">
          <span>{formatAddress(item.recipient, 6)}</span>
          <CopyButton value={item.recipient} label="recipient address" />
        </div>
      ),
    },
    {
      id: 'total',
      header: 'Total Amount',
      sortable: true,
      sortValue: (item) => item.totalAmount,
      cell: (item) => `${formatTokenAmount(item.totalAmount, 7)} XLM`,
    },
    {
      id: 'withdrawn',
      header: 'Withdrawn',
      sortable: true,
      sortValue: (item) => item.withdrawn,
      cell: (item) => `${formatTokenAmount(item.withdrawn, 7)} XLM`,
    },
    {
      id: 'status',
      header: 'Status',
      sortable: true,
      sortValue: streamStatus,
      cell: (item) => <StatusBadge status={streamStatus(item)} />,
    },
    {
      id: 'action',
      header: 'Action',
      cell: (item) => (
        <button
          type="button"
          onClick={() => handleLookup(item.id)}
          className="text-purple-400 underline hover:text-purple-300"
        >
          Inspect
        </button>
      ),
    },
  ];

  return (
    <div className="bg-background text-foreground min-h-screen selection:bg-purple-500/30 selection:text-purple-200">
      <AppHeader />
      <main className="relative z-10 mx-auto max-w-6xl px-6 pt-12 pb-24">
        <Link
          href="/"
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-2 text-sm transition-colors"
        >
          <ArrowLeft className="h-4 w-4" /> Back to overview
        </Link>

        <div className="mt-6 mb-10">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/20 bg-cyan-500/5 px-3 py-1 text-xs font-semibold tracking-wide text-cyan-300">
            <Droplets className="h-3.5 w-3.5" /> Stellar Streams
          </span>
          <h1 className="text-foreground mt-4 text-4xl font-extrabold tracking-tight sm:text-5xl">
            Continuous payment streams
          </h1>
          <p className="text-muted-foreground mt-3 max-w-2xl text-lg font-light">
            Lock tokens on Soroban and let them vest by the second to a recipient. Withdraw anytime,
            cancel to refund the unvested balance, or use a cliff for milestones.
          </p>
        </div>

        {!isContractConfigured && (
          <div className="mb-8 flex items-start gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-200">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="font-semibold">Stream contract not configured</p>
              <p className="mt-1 font-light text-amber-200/80">
                Deploy the <code className="font-mono">stream</code> contract and set{' '}
                <code className="font-mono">NEXT_PUBLIC_STREAM_CONTRACT_ID</code> to enable the
                dashboard. See{' '}
                <a
                  href={`${REPO_URL}/blob/main/docs/development-guide.md`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-medium underline hover:text-amber-100"
                >
                  docs/development-guide.md
                </a>{' '}
                for deployment instructions.
              </p>
            </div>
          </div>
        )}

        <div className="border-border bg-card mb-8 flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-6 py-4">
          <div className="flex items-center gap-2 text-sm">
            {isConnected ? (
              <>
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
                <span className="text-foreground/80 font-mono">
                  {formatAddress(activeAddress ?? '', 6)}
                </span>
                {activeAddress ? <CopyButton value={activeAddress} label="wallet address" /> : null}
              </>
            ) : (
              <>
                <span className="h-2 w-2 rounded-full bg-rose-500" />
                <span className="text-muted-foreground">Wallet not connected</span>
              </>
            )}
          </div>
          {isConnected ? (
            <button
              onClick={disconnect}
              className="border-border bg-card text-foreground hover:bg-secondary rounded-lg border px-4 py-2 text-xs font-semibold transition"
            >
              Disconnect
            </button>
          ) : (
            <div className="relative">
              <button
                onClick={() => setPickerOpen((open) => !open)}
                disabled={isConnecting}
                aria-haspopup="menu"
                aria-expanded={pickerOpen}
                className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-purple-600 to-cyan-500 px-4 py-2 text-xs font-semibold text-white shadow-md transition hover:brightness-110 disabled:pointer-events-none disabled:opacity-50"
              >
                {isConnecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wallet className="h-3.5 w-3.5" />
                )}
                Connect wallet
                <ChevronDown
                  className={`h-3.5 w-3.5 transition-transform ${pickerOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {pickerOpen && (
                <>
                  {/* Invisible backdrop: a click anywhere else closes the picker. */}
                  <button
                    type="button"
                    aria-hidden
                    tabIndex={-1}
                    onClick={() => setPickerOpen(false)}
                    className="fixed inset-0 z-10 cursor-default"
                  />
                  <div
                    role="menu"
                    aria-label="Choose a wallet"
                    className="absolute right-0 z-20 mt-2 w-48 overflow-hidden rounded-xl border border-slate-800 bg-[#0b0b16] py-1 shadow-2xl shadow-black/50"
                  >
                    {WALLET_PROVIDER_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="menuitem"
                        onClick={() => handleConnect(option.id)}
                        className="flex w-full items-center px-4 py-2.5 text-left text-xs font-semibold text-slate-300 transition hover:bg-slate-900 hover:text-white"
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        <NotificationBanner
          kind={error ? 'error' : success ? 'success' : null}
          message={error ?? success ?? ''}
          copyValue={error ? undefined : (lastTxHash ?? undefined)}
          copyLabel="transaction hash"
          className="mb-6"
          enterFrom="top"
        />

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Create */}
          <form
            onSubmit={handleCreate}
            className="border-border bg-card space-y-6 rounded-2xl border p-6 lg:col-span-5"
          >
            <h2 className="text-muted-foreground text-sm font-semibold tracking-wider uppercase">
              New stream
            </h2>

            <fieldset disabled={!isContractConfigured} className="space-y-6">
              <Input
                label="Recipient"
                value={recipient}
                onChange={(e) => setRecipient(e.target.value)}
                placeholder="G..."
                aria-invalid={Boolean(formErrors.recipient)}
                error={formErrors.recipient}
                disabled={!isContractConfigured}
              />

              <Input
                label="Token contract"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="C..."
                aria-invalid={Boolean(formErrors.token)}
                error={formErrors.token}
                disabled={!isContractConfigured}
              />

              <div className="grid grid-cols-2 gap-4">
                <Input
                  label="Amount"
                  type="number"
                  min="0"
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  aria-invalid={Boolean(formErrors.amount)}
                  error={formErrors.amount}
                  disabled={!isContractConfigured}
                />
                <Input
                  label="Duration (days)"
                  type="number"
                  min="1"
                  value={durationDays}
                  onChange={(e) => setDurationDays(e.target.value)}
                  aria-invalid={Boolean(formErrors.durationDays)}
                  error={formErrors.durationDays}
                  disabled={!isContractConfigured}
                />
              </div>

              <Input
                label="Cliff (days, 0 = none)"
                type="number"
                min="0"
                value={cliffDays}
                onChange={(e) => setCliffDays(e.target.value)}
                aria-invalid={Boolean(formErrors.cliffDays)}
                error={formErrors.cliffDays}
                disabled={!isContractConfigured}
              />

              <div className="space-y-2">
                <Button
                  type="submit"
                  disabled={busy || !isConnected || !isContractConfigured || !isFormValid}
                  loading={busy}
                  className="w-full"
                >
                  {!isContractConfigured
                    ? 'Stream contract not configured'
                    : busy
                      ? 'Creating stream'
                      : 'Create stream'}
                </Button>
                {!isContractConfigured && (
                  <p className="text-center text-xs text-amber-300/80">
                    Set <code className="font-mono">NEXT_PUBLIC_STREAM_CONTRACT_ID</code> to enable
                    stream creation.
                  </p>
                )}
              </div>
            </fieldset>
          </form>

          {/* Inspect */}
          <div className="space-y-6 lg:col-span-7">
            <div className="border-border bg-card rounded-2xl border p-6">
              <h2 className="text-muted-foreground mb-4 text-sm font-semibold tracking-wider uppercase">
                Inspect a stream
              </h2>
              <div className="flex gap-3">
                <input
                  value={lookupId}
                  onChange={(e) => {
                    setLookupId(e.target.value);
                    if (lookupError) setLookupError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleLookup(lookupId);
                  }}
                  placeholder="Stream id"
                  list="recent-stream-ids"
                  aria-invalid={Boolean(lookupError)}
                  aria-describedby={lookupError ? 'stream-lookup-error' : undefined}
                  className="border-input bg-background text-foreground placeholder:text-muted-foreground w-full rounded-xl border px-4 py-2.5 font-mono text-sm focus:border-purple-500 focus:outline-none"
                />
                <datalist id="recent-stream-ids">
                  {recentIds.map((id) => (
                    <option key={id} value={id} />
                  ))}
                </datalist>
                <button
                  onClick={() => handleLookup(lookupId)}
                  disabled={loadingStream || !lookupId}
                  className="inline-flex items-center gap-2 rounded-xl bg-purple-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-purple-500 disabled:pointer-events-none disabled:opacity-40"
                >
                  {loadingStream ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Search className="h-4 w-4" />
                  )}
                  Load
                </button>
              </div>

              {lookupError && (
                <p id="stream-lookup-error" role="alert" className="mt-2 text-xs text-rose-300">
                  {lookupError}
                </p>
              )}

              <div className="mt-2 flex h-5 items-center justify-between text-[10px] text-slate-500">
                <span>
                  {recentIds.length > 0
                    ? 'Recent lookups are remembered on this device.'
                    : 'Your recent lookups will appear here.'}
                </span>
                {recentIds.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="inline-flex items-center gap-1 transition-colors hover:text-white"
                  >
                    <History className="h-3 w-3" /> Clear history
                  </button>
                )}
              </div>

              {loadingStream && (
                <div className="border-border bg-secondary/60 mt-6 space-y-4 rounded-xl border p-5">
                  <span role="status" className="sr-only">
                    Loading stream
                  </span>
                  <div className="flex items-center justify-between">
                    <Skeleton width={120} height="1rem" rounded="sm" />
                    <Skeleton width={72} height="1.25rem" rounded="full" />
                  </div>
                  <Skeleton height="0.5rem" rounded="full" />
                  <div className="space-y-2">
                    <Skeleton height="0.75rem" width="60%" rounded="sm" />
                    <Skeleton height="0.75rem" width="45%" rounded="sm" />
                  </div>
                </div>
              )}

              {!loadingStream && stream && (
                <div className="border-border bg-secondary/60 mt-6 space-y-4 rounded-xl border p-5 font-mono text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-foreground text-sm font-bold">Stream #{stream.id}</span>
                    <div className="flex items-center gap-2">
                      <CopyButton
                        value={streamShareUrl}
                        label="stream link"
                        onCopy={() => notify('success', 'Stream link copied to clipboard.')}
                        onCopyError={() =>
                          notify(
                            'error',
                            'Could not copy the stream link. Check your clipboard permissions and try again.',
                          )
                        }
                      />
                      <StatusBadge status={status ?? 'unknown'} />
                    </div>
                  </div>

                  <ProgressBar value={progress / 100} label="Vested" />
                  <div className="text-muted-foreground flex justify-between text-[10px]">
                    <span>{formatBps(progress)} vested</span>
                    <span>{formatDuration(streamMetrics?.remainingSeconds ?? 0)} remaining</span>
                  </div>
                  <p className="text-muted-foreground text-[10px]">
                    {streamTimeline(stream, nowSeconds)}
                  </p>

                  <VestingChart stream={stream} />

                  <dl className="border-border grid grid-cols-2 gap-4 border-t pt-4">
                    <div>
                      <dt className="text-muted-foreground text-[10px] uppercase">Recipient</dt>
                      <dd className="text-foreground/80 mt-1 flex items-center gap-2">
                        <span>{formatAddress(stream.recipient, 6)}</span>
                        <CopyButton value={stream.recipient} label="recipient address" />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-[10px] uppercase">Total</dt>
                      <dd className="text-foreground/80 mt-1">
                        {formatAmount(stream.totalAmount)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground text-[10px] uppercase">Withdrawn</dt>
                      <dd className="text-foreground/80 mt-1">{formatAmount(stream.withdrawn)}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] text-slate-500 uppercase">Paused time</dt>
                      <dd className="mt-1 text-slate-300">
                        {formatDuration(accumulatedPauseSeconds)}
                      </dd>
                    </div>
                    {feeBps !== null && feeBps > 0 ? (
                      <>
                        <div>
                          <dt className="text-muted-foreground text-[10px] uppercase">
                            Claimable (gross)
                          </dt>
                          <dd className="mt-1 font-bold text-cyan-300">
                            {formatAmount(claimable)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground text-[10px] uppercase">
                            Protocol fee ({feeBps}%)
                          </dt>
                          <dd className="mt-1 font-bold text-cyan-300">
                            {formatAmount(feeAmount)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground text-[10px] uppercase">
                            Net amount
                          </dt>
                          <dd className="mt-1 font-bold text-cyan-300">
                            {formatAmount(netAmount)}
                          </dd>
                        </div>
                      </>
                    ) : (
                      <div>
                        <dt className="text-muted-foreground text-[10px] uppercase">Claimable</dt>
                        <dd className="mt-1 font-bold text-cyan-300">{formatAmount(netAmount)}</dd>
                      </div>
                    )}
                  </dl>

                  <div className="flex flex-wrap gap-3 border-t border-slate-900 pt-4">
                    {isSender && !isPaused && !stream.cancelled && (
                      <button
                        onClick={runPause}
                        disabled={busy || !isConnected}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/50 px-4 py-2 font-semibold text-slate-200 transition hover:bg-slate-900 disabled:pointer-events-none disabled:opacity-40"
                      >
                        {pauseStream.status === 'pending' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                        ) : (
                          <Pause className="h-3.5 w-3.5 text-amber-400" />
                        )}
                        Pause
                      </button>
                    )}
                    {isSender && isPaused && !stream.cancelled && (
                      <button
                        onClick={runResume}
                        disabled={busy || !isConnected}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/50 px-4 py-2 font-semibold text-slate-200 transition hover:bg-slate-900 disabled:pointer-events-none disabled:opacity-40"
                      >
                        {resumeStream.status === 'pending' ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin text-emerald-400" />
                        ) : (
                          <Play className="h-3.5 w-3.5 text-emerald-400" />
                        )}
                        Resume
                      </button>
                    )}
                    <button
                      onClick={runWithdraw}
                      disabled={
                        busy ||
                        !isConnected ||
                        contractClaimable <= 0n ||
                        stream.cancelled ||
                        isPaused
                      }
                      className="border-border bg-card text-foreground hover:bg-secondary inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 font-semibold transition disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Droplets className="h-3.5 w-3.5 text-cyan-400" /> Withdraw
                    </button>
                    <button
                      onClick={runCancel}
                      disabled={busy || !isConnected || stream.cancelled}
                      className="border-border bg-card text-foreground hover:bg-secondary inline-flex items-center gap-1.5 rounded-lg border px-4 py-2 font-semibold transition disabled:pointer-events-none disabled:opacity-40"
                    >
                      <Ban className="h-3.5 w-3.5 text-rose-400" /> Cancel
                    </button>
                    <a
                      href={`${expertUrl}/contract/${activeContractId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 px-2 py-2 text-[10px] transition"
                    >
                      Explorer <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  {isSender && (
                    <div className="space-y-4 border-t border-slate-900 pt-4">
                      <div className="flex items-center gap-2 text-[10px] tracking-wider text-slate-500 uppercase">
                        <History className="h-3 w-3" /> Sender controls
                      </div>

                      <form
                        onSubmit={handleTopUp}
                        className="space-y-2 rounded-lg border border-slate-900 bg-slate-950/40 p-3"
                      >
                        <label
                          htmlFor="top-up-amount"
                          className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-400 uppercase"
                        >
                          <PlusCircle className="h-3.5 w-3.5 text-cyan-400" /> Top up
                        </label>
                        <p className="text-[10px] font-light text-slate-500">
                          Adds tokens and extends the end date at the current payment rate.
                          Already-vested tokens stay vested.
                        </p>
                        <div className="flex gap-2">
                          <input
                            id="top-up-amount"
                            type="number"
                            min="0"
                            step="any"
                            value={topUpAmount}
                            onChange={(e) => {
                              setTopUpAmount(e.target.value);
                              if (topUpStream.status === 'error') topUpStream.reset();
                            }}
                            placeholder={`Amount in ${streamToken?.symbol ?? 'token units'}`}
                            aria-invalid={Boolean(topUpValidation)}
                            className="w-full rounded-lg border border-slate-900 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-purple-500 focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={
                              busy ||
                              !isConnected ||
                              !topUpAmount.trim() ||
                              stream.cancelled ||
                              nowSeconds >= stream.endTime ||
                              Boolean(topUpValidation)
                            }
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-cyan-500 disabled:pointer-events-none disabled:opacity-40"
                          >
                            {topUpStream.status === 'pending' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <PlusCircle className="h-3.5 w-3.5" />
                            )}
                            Top up
                          </button>
                        </div>
                        {(topUpValidation || topUpError) && (
                          <p role="alert" className="text-[10px] text-rose-300">
                            {topUpValidation ?? topUpError}
                          </p>
                        )}
                      </form>

                      <form
                        onSubmit={handleReduce}
                        className="space-y-2 rounded-lg border border-slate-900 bg-slate-950/40 p-3"
                      >
                        <label
                          htmlFor="reduce-total"
                          className="flex items-center gap-1.5 text-[10px] font-semibold text-slate-400 uppercase"
                        >
                          <MinusCircle className="h-3.5 w-3.5 text-amber-400" /> Reduce total
                        </label>
                        <p className="text-[10px] font-light text-slate-500">
                          Sets a new total and refunds the difference to you immediately. The
                          payment rate is unchanged, so the stream ends sooner. It cannot go below
                          the amount already vested.
                        </p>
                        <div className="flex gap-2">
                          <input
                            id="reduce-total"
                            type="number"
                            min="0"
                            step="any"
                            value={reduceTotal}
                            onChange={(e) => {
                              setReduceTotal(e.target.value);
                              if (reduceStream.status === 'error') reduceStream.reset();
                            }}
                            placeholder={`New total (current ${formatAmount(stream.totalAmount)})`}
                            aria-invalid={Boolean(reduceValidation)}
                            className="w-full rounded-lg border border-slate-900 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-200 focus:border-purple-500 focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={
                              busy ||
                              !isConnected ||
                              !reduceTotal.trim() ||
                              stream.cancelled ||
                              Boolean(reduceValidation)
                            }
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:pointer-events-none disabled:opacity-40"
                          >
                            {reduceStream.status === 'pending' ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <MinusCircle className="h-3.5 w-3.5" />
                            )}
                            Reduce
                          </button>
                        </div>
                        {(reduceValidation || reduceError) && (
                          <p role="alert" className="text-[10px] text-rose-300">
                            {reduceValidation ?? reduceError}
                          </p>
                        )}
                      </form>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Listed Streams & Export Section */}
        <div className="mt-12 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-foreground text-xl font-bold">Streams</h2>
              <p className="text-muted-foreground mt-1 text-sm">
                {isConnected
                  ? isStatusFilterActive
                    ? `${filteredStreams.length} of ${loadedStreams.length} stream${loadedStreams.length === 1 ? '' : 's'} shown`
                    : `${loadedStreams.length} stream${loadedStreams.length === 1 ? '' : 's'} loaded`
                  : 'Connect a wallet to view and export streams'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Select
                options={STREAM_STATUS_FILTERS.map((option) => ({
                  value: option.value,
                  label: option.label,
                }))}
                value={statusFilter}
                onChange={(value) => handleStatusFilterChange(parseStreamStatusFilter(value))}
                aria-label="Filter streams by status"
                className="w-36"
              />
              <Link
                href="/streams/my"
                className="border-border bg-card text-foreground hover:bg-secondary inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-sm font-semibold transition"
              >
                <Inbox className="h-4 w-4" aria-hidden="true" /> My streams
              </Link>
              <Link
                href="/activity"
                className="inline-flex items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-4 py-2 text-sm font-semibold text-slate-300 transition hover:bg-slate-900 hover:text-white"
              >
                <History className="h-4 w-4" aria-hidden="true" /> Activity
              </Link>
              <Button
                type="button"
                onClick={handleExportCsv}
                disabled={loadedStreams.length === 0 || !isConnected}
                variant="secondary"
                className="inline-flex items-center gap-2"
                aria-label="Export CSV"
              >
                <Download className="h-4 w-4" /> Export CSV
              </Button>
            </div>
          </div>

          <DataTable
            caption={
              activeAddress
                ? `Streams for ${formatAddress(activeAddress, 6)}`
                : 'Streams for the connected wallet'
            }
            columns={streamColumns}
            rows={filteredStreams}
            getRowKey={(item) => item.id}
            loading={listingLoading}
            loadingState={
              <div className="space-y-3 rounded-2xl border border-slate-900 bg-slate-950/40 p-6">
                <Skeleton height="1.5rem" width="30%" rounded="sm" />
                <Skeleton height="1rem" width="60%" rounded="sm" />
              </div>
            }
            emptyState={
              isConnected ? (
                <div className="space-y-3 rounded-2xl border border-slate-900 bg-slate-950/40 p-8 text-center">
                  {loadedStreams.length > 0 && isStatusFilterActive ? (
                    <>
                      <p className="text-sm text-slate-400">
                        No {statusFilterLabel.toLowerCase()} streams match this filter.
                      </p>
                      <button
                        type="button"
                        onClick={() => handleStatusFilterChange('all')}
                        className="text-xs font-semibold text-purple-400 underline transition hover:text-purple-300"
                      >
                        Show all streams
                      </button>
                    </>
                  ) : (
                    <p className="text-sm text-slate-400">No streams found for this address.</p>
                  )}
                </div>
              ) : null
            }
            className="font-mono"
          />

          {!listingLoading && loadedStreams.length > 0 && (
            <div className="flex flex-col items-center justify-center pt-2">
              {hasMore ? (
                <Button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                  loading={loadingMore}
                  variant="secondary"
                  className="px-6 py-2"
                >
                  {loadingMore ? 'Loading more streams...' : 'Load more'}
                </Button>
              ) : (
                <p className="text-muted-foreground text-xs">End of list — all streams loaded</p>
              )}
            </div>
          )}
        </div>
      </main>
      <Footer />

      <Modal
        open={reviewAction !== null}
        onOpenChange={(open) => {
          if (
            !open &&
            (createStream.status === 'pending' ||
              withdrawStream.status === 'pending' ||
              cancelStream.status === 'pending')
          )
            return;
          if (!open) setReviewAction(null);
        }}
        title={
          reviewAction?.type === 'create'
            ? 'Review stream creation'
            : reviewAction?.type === 'withdraw'
              ? 'Review withdrawal'
              : 'Cancel stream'
        }
      >
        {reviewAction && (
          <div className="space-y-4">
            <p className="text-muted-foreground text-sm leading-relaxed">
              Review the transaction details before sending it to your wallet.
            </p>
            <dl className="divide-border border-border divide-y rounded-xl border text-sm">
              <div className="flex items-start justify-between gap-4 px-4 py-3">
                <dt className="text-muted-foreground">Operation</dt>
                <dd className="text-foreground font-medium">
                  {reviewAction.type === 'create'
                    ? 'Create stream'
                    : reviewAction.type === 'withdraw'
                      ? 'Withdraw'
                      : 'Cancel stream'}
                </dd>
              </div>
              {'streamId' in reviewAction && (
                <div className="flex items-start justify-between gap-4 px-4 py-3">
                  <dt className="text-muted-foreground">Stream ID</dt>
                  <dd className="text-foreground font-mono">#{reviewAction.streamId}</dd>
                </div>
              )}
              <div className="flex items-start justify-between gap-4 px-4 py-3">
                <dt className="text-muted-foreground">
                  {reviewAction.type === 'cancel' ? 'Returned to' : 'Recipient'}
                </dt>
                <dd className="text-foreground flex items-center gap-2 font-mono text-xs">
                  <span>{formatAddress(reviewAction.recipient, 6)}</span>
                  <CopyButton value={reviewAction.recipient} label="recipient address" />
                </dd>
              </div>
              <div className="flex items-start justify-between gap-4 px-4 py-3">
                <dt className="text-muted-foreground">Amount</dt>
                <dd className="text-foreground font-medium">{reviewAction.amount}</dd>
              </div>
              {reviewAction.type === 'withdraw' && (
                <>
                  <div className="flex items-start justify-between gap-4 px-4 py-3">
                    <dt className="text-muted-foreground">Protocol fee</dt>
                    <dd className="text-foreground">{reviewAction.fee}</dd>
                  </div>
                  <div className="flex items-start justify-between gap-4 px-4 py-3">
                    <dt className="text-muted-foreground">Gross claimable</dt>
                    <dd className="text-foreground">{reviewAction.gross}</dd>
                  </div>
                </>
              )}
              {reviewAction.type === 'create' && (
                <>
                  <div className="flex items-start justify-between gap-4 px-4 py-3">
                    <dt className="text-muted-foreground">Token</dt>
                    <dd className="text-foreground flex items-center gap-2 font-mono text-xs">
                      <span>{formatAddress(reviewAction.token, 6)}</span>
                      <CopyButton value={reviewAction.token} label="token contract" />
                    </dd>
                  </div>
                  <div className="flex items-start justify-between gap-4 px-4 py-3">
                    <dt className="text-muted-foreground">Schedule</dt>
                    <dd className="text-foreground text-right text-xs">
                      <div>Start: {new Date(reviewAction.startTime * 1000).toLocaleString()}</div>
                      <div>Cliff: {new Date(reviewAction.cliffTime * 1000).toLocaleString()}</div>
                      <div>End: {new Date(reviewAction.endTime * 1000).toLocaleString()}</div>
                    </dd>
                  </div>
                </>
              )}
              <div className="flex items-start justify-between gap-4 px-4 py-3">
                <dt className="text-muted-foreground">Network fee</dt>
                <dd className="text-foreground text-right text-xs">
                  Estimated in wallet before signing
                </dd>
              </div>
            </dl>
            <div className="flex flex-wrap justify-end gap-3">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setReviewAction(null)}
                disabled={
                  createStream.status === 'pending' ||
                  withdrawStream.status === 'pending' ||
                  cancelStream.status === 'pending'
                }
              >
                {reviewAction.type === 'cancel' ? 'Keep stream' : 'Cancel'}
              </Button>
              <Button
                type="button"
                onClick={() => void confirmReviewAction()}
                loading={
                  createStream.status === 'pending' ||
                  withdrawStream.status === 'pending' ||
                  cancelStream.status === 'pending'
                }
              >
                {reviewAction.type === 'cancel' ? 'Confirm cancel' : 'Send to wallet'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
