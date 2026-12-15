'use client';

import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Droplets,
  ExternalLink,
  Info,
  Loader2,
  Play,
  Search,
  TriangleAlert,
  Wallet,
} from 'lucide-react';
import { AppHeader } from '../../components/AppHeader';
import {
  cn,
  DataTable,
  Footer,
  Modal,
  NumberInput,
  Popover,
  Select,
  Spinner,
  Skeleton,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Tooltip,
  type DataTableColumn,
} from '@stellar-starter-kit/ui';
import {
  formatAddress,
  formatBps,
  formatDuration,
  formatTokenAmount,
} from '@stellar-starter-kit/utils';
import { REPO_URL } from '../../lib/constants';

/**
 * Internal component gallery (`/ui`).
 *
 * Renders every UI primitive the dashboard uses — in all variants and states —
 * on one page so design review and screenshot diffing do not require wiring
 * components into a real flow. This page is intentionally not linked from the
 * site header; it is reachable by URL only (see issue #131).
 */

// ---------------------------------------------------------------------------
// Primitive recipes, copied verbatim from the dashboard pages they came from.
// If a class recipe changes in `streams`/`escrow`, change it here too.
// ---------------------------------------------------------------------------

const buttonBase =
  'inline-flex items-center justify-center gap-2 font-semibold transition disabled:pointer-events-none disabled:opacity-40';

const buttonVariants = {
  primary:
    'rounded-xl bg-gradient-to-r from-purple-600 to-cyan-500 text-white shadow-lg hover:brightness-110',
  secondary: 'rounded-xl bg-purple-600 text-white hover:bg-purple-500',
  outline: 'rounded-lg border border-border bg-card text-foreground hover:bg-secondary',
  ghost: 'rounded-lg text-muted-foreground hover:text-foreground',
  danger: 'rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20',
} as const;

const buttonSizes = {
  xs: 'px-4 py-2 text-xs',
  sm: 'px-5 py-2.5 text-sm',
  md: 'px-6 py-3 text-sm',
} as const;

const inputClassName =
  'w-full rounded-xl border border-input bg-background px-4 py-2.5 font-mono text-sm text-foreground placeholder:text-muted-foreground focus:border-purple-500 focus:outline-none';

const badgeVariants = {
  cyan: 'border-cyan-500/20 bg-cyan-500/5 text-cyan-700 dark:text-cyan-300',
  purple: 'border-purple-500/20 bg-purple-500/5 text-purple-700 dark:text-purple-300',
  emerald: 'border-emerald-500/20 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300',
  amber: 'border-amber-500/20 bg-amber-500/5 text-amber-700 dark:text-amber-300',
  rose: 'border-rose-500/20 bg-rose-500/5 text-rose-700 dark:text-rose-300',
  slate: 'border-border bg-secondary text-foreground/80',
} as const;

type BadgeVariant = keyof typeof badgeVariants;

function Badge({
  variant = 'cyan',
  children,
}: {
  variant?: BadgeVariant;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold tracking-wide',
        badgeVariants[variant],
      )}
    >
      {children}
    </span>
  );
}

function GallerySection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-border bg-card rounded-2xl border p-6">
      <h2 className="text-muted-foreground text-sm font-semibold tracking-wider uppercase">
        {title}
      </h2>
      <p className="text-muted-foreground mt-1 text-xs font-light">{description}</p>
      <div className="mt-6">{children}</div>
    </section>
  );
}

const sampleContractAddress = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

function CopyValue({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  React.useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(value).catch(() => undefined);
        setCopied(true);
      }}
      className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/50 px-2.5 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-900 hover:text-white focus-visible:ring-2 focus-visible:ring-cyan-400/70 focus-visible:outline-none"
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : 'Copy address'}
    </button>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <span className="text-muted-foreground w-40 shrink-0 text-xs font-semibold tracking-wider uppercase">
        {label}
      </span>
      <div className="flex flex-wrap items-center gap-3">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// DataTable demo data
// ---------------------------------------------------------------------------

type GalleryStream = {
  id: string;
  recipient: string;
  totalAmount: bigint;
  status: 'streaming' | 'scheduled' | 'completed';
};

const galleryStreams: GalleryStream[] = [
  {
    id: '101',
    recipient: 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ',
    totalAmount: 5_000_000_000n,
    status: 'streaming',
  },
  {
    id: '42',
    recipient: 'GC2B262OCPB4IA7CBZ77GLL7CQK7747754S727772656372657424242',
    totalAmount: 1_234_567_000n,
    status: 'scheduled',
  },
  {
    id: '7',
    recipient: 'GDMOCKRECIPIENTZQ4Q7M4M6Q4M6Q4M6Q4M6Q4M6Q4M6Q4M6Q4M6',
    totalAmount: 250_000_000n,
    status: 'completed',
  },
];

const galleryColumns: DataTableColumn<GalleryStream>[] = [
  {
    id: 'id',
    header: 'ID',
    sortable: true,
    sortValue: (row) => row.id,
    cell: (row) => <span className="font-mono font-semibold text-white">#{row.id}</span>,
  },
  {
    id: 'recipient',
    header: 'Recipient',
    cell: (row) => <span className="font-mono">{formatAddress(row.recipient, 6)}</span>,
  },
  {
    id: 'total',
    header: 'Total amount',
    sortable: true,
    sortValue: (row) => row.totalAmount.toString(),
    cell: (row) => <span className="font-mono">{formatTokenAmount(row.totalAmount, 7)} XLM</span>,
  },
  {
    id: 'status',
    header: 'Status',
    sortable: true,
    sortValue: (row) => row.status,
    cell: (row) => <StatusBadge status={row.status} />,
  },
];

// ---------------------------------------------------------------------------
// Gallery
// ---------------------------------------------------------------------------

export default function UiGallery() {
  const [loading, setLoading] = useState(false);
  const [toggled, setToggled] = useState(false);
  const [amount, setAmount] = useState('100.0000000');
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedNetwork, setSelectedNetwork] = useState('testnet');

  return (
    <div className="bg-background text-foreground min-h-screen selection:bg-purple-500/30 selection:text-purple-200">
      <AppHeader />

      <main className="relative z-10 mx-auto max-w-5xl px-6 py-16">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant="amber">
            <span className="h-1.5 w-1.5 rounded-full bg-amber-400" /> Internal
          </Badge>
          <Badge variant="slate">Not linked from the site navigation</Badge>
        </div>
        <h1 className="text-foreground mt-6 text-3xl font-extrabold tracking-tight sm:text-4xl">
          Component gallery
        </h1>
        <p className="text-muted-foreground mt-4 max-w-2xl text-sm leading-relaxed font-light">
          Every dashboard primitive in every variant and state, on one page, for design review and
          screenshot diffing. Reach it at <code className="font-mono text-cyan-300">/ui</code>; it
          is deliberately absent from the header. The shared{' '}
          <code className="font-mono text-cyan-300">cn</code> helper comes from{' '}
          <code className="font-mono text-cyan-300">@stellar-starter-kit/ui</code>.
        </p>

        <div className="mt-10 space-y-6">
          {/* -------------------------------------------------- Buttons */}
          <GallerySection
            title="Buttons"
            description="Primary gradient, solid, outline, ghost, and danger variants with size, icon, loading, and disabled states."
          >
            <Row label="Variants">
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.md)}
              >
                <Play className="h-4 w-4" /> Primary
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.secondary, buttonSizes.sm)}
              >
                <Search className="h-4 w-4" /> Secondary
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.outline, buttonSizes.sm)}
              >
                <Wallet className="h-3.5 w-3.5" /> Outline
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.ghost, buttonSizes.sm)}
              >
                Ghost
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.danger, buttonSizes.sm)}
              >
                Danger
              </button>
            </Row>
            <div className="border-border border-t" />
            <Row label="Sizes">
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.xs)}
              >
                Extra small
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.sm)}
              >
                Small
              </button>
              <button
                type="button"
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.md)}
              >
                Medium
              </button>
            </Row>
            <div className="border-border border-t" />
            <Row label="States">
              <button
                type="button"
                disabled
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.md)}
              >
                Disabled
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setLoading(true);
                  window.setTimeout(() => setLoading(false), 1500);
                }}
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.md)}
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {loading ? 'Submitting…' : 'Click for loading state'}
              </button>
              <button
                type="button"
                aria-pressed={toggled}
                onClick={() => setToggled((value) => !value)}
                className={cn(
                  buttonBase,
                  buttonVariants.outline,
                  buttonSizes.sm,
                  toggled && 'border-cyan-500/40 text-cyan-300',
                )}
              >
                {toggled ? 'Toggled on' : 'Toggled off'}
              </button>
            </Row>
          </GallerySection>

          {/* -------------------------------------------------- Form controls */}
          <GallerySection
            title="Form controls"
            description="Text and number inputs in default, focus, disabled, and error states, plus textarea and select."
          >
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <label className="block">
                <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                  Default input
                </span>
                <input className={cn(inputClassName, 'mt-2')} placeholder="G..." defaultValue="" />
              </label>
              <div>
                <NumberInput
                  label="Token amount (7 decimals)"
                  decimals={7}
                  value={amount}
                  onValueChange={setAmount}
                />
              </div>
              <label className="block">
                <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                  Disabled input
                </span>
                <input
                  disabled
                  defaultValue="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
                  className={cn(inputClassName, 'mt-2 cursor-not-allowed opacity-40')}
                />
              </label>
              <label className="block">
                <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                  Error input
                </span>
                <input
                  defaultValue="not-a-contract-id"
                  aria-invalid
                  className={cn(inputClassName, 'mt-2 border-rose-500/50 focus:border-rose-500')}
                />
                <span className="mt-1.5 block text-xs text-rose-400">
                  Must be a C... contract id.
                </span>
              </label>
              <Select
                label="Select"
                options={[
                  { value: 'local', label: 'Local' },
                  { value: 'testnet', label: 'Testnet' },
                  { value: 'mainnet', label: 'Mainnet' },
                ]}
                value={selectedNetwork}
                onChange={setSelectedNetwork}
              />
              <Select
                label="Disabled select"
                options={[
                  { value: 'xlm', label: 'XLM (Native)' },
                  { value: 'usdc', label: 'USDC' },
                ]}
                value="xlm"
                disabled
              />
              <Select
                label="Error select"
                options={[
                  { value: 'xlm', label: 'XLM (Native)' },
                  { value: 'usdc', label: 'USDC' },
                ]}
                placeholder="Choose a token"
                error="Select a token."
              />
              <label className="block">
                <span className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                  Textarea
                </span>
                <textarea
                  rows={3}
                  placeholder="Label (optional)"
                  className={cn(inputClassName, 'mt-2 resize-y font-sans')}
                />
              </label>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Tabs */}
          <GallerySection
            title="Tabs"
            description="Accessible tab groups switch panels with click, Left/Right Arrow, Home, and End."
          >
            <Tabs defaultValue="active">
              <TabsList aria-label="Stream status">
                <TabsTrigger value="active">Active</TabsTrigger>
                <TabsTrigger value="completed">Completed</TabsTrigger>
              </TabsList>
              <TabsContent value="active">
                <h3 className="font-semibold text-white">Active streams</h3>
                <p className="mt-1 text-slate-400">Streams currently sending payments.</p>
              </TabsContent>
              <TabsContent value="completed">
                <h3 className="font-semibold text-white">Completed streams</h3>
                <p className="mt-1 text-slate-400">Streams that have finished their schedule.</p>
              </TabsContent>
            </Tabs>
          </GallerySection>

          {/* -------------------------------------------------- Spinners */}
          <GallerySection
            title="Spinners"
            description="Busy indicators in three sizes. They inherit the current colour and stop animating when the user prefers reduced motion."
          >
            <Row label="Sizes">
              <Spinner size="sm" />
              <Spinner size="md" />
              <Spinner size="lg" />
            </Row>
            <div className="border-t border-slate-900" />
            <Row label="Inside a button">
              <button
                type="button"
                disabled
                className={cn(buttonBase, buttonVariants.primary, buttonSizes.md)}
              >
                <Spinner size="sm" label="Submitting transaction" /> Submitting
              </button>
            </Row>
            <div className="border-t border-slate-900" />
            <Row label="Colour inheritance">
              <Spinner label="Signing transaction" className="text-cyan-400" />
              <span className="text-xs text-slate-500">status role, cyan current colour</span>
            </Row>
          </GallerySection>

          {/* -------------------------------------------------- Badges */}
          <GallerySection
            title="Badges & status chips"
            description="Pill variants used for protocol tags and stream/escrow statuses."
          >
            <Row label="Variants">
              {(Object.keys(badgeVariants) as BadgeVariant[]).map((variant) => (
                <Badge key={variant} variant={variant}>
                  {variant}
                </Badge>
              ))}
            </Row>
            <div className="border-border border-t" />
            <Row label="With icon">
              <Badge variant="cyan">
                <Droplets className="h-3.5 w-3.5" /> Stellar Streams Protocol
              </Badge>
              <Badge variant="emerald">Active</Badge>
              <Badge variant="amber">Cancelling</Badge>
              <Badge variant="rose">Cancelled</Badge>
              <Badge variant="slate">Ended</Badge>
            </Row>
            <div className="border-border border-t" />
            <Row label="Status dots">
              <span className="text-foreground/80 flex items-center gap-2 text-sm">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> Connected
              </span>
              <span className="text-muted-foreground flex items-center gap-2 text-sm">
                <span className="h-2 w-2 rounded-full bg-rose-500" /> Wallet not connected
              </span>
            </Row>
          </GallerySection>

          {/* -------------------------------------------------- Data table */}
          <GallerySection
            title="Data table"
            description="Typed columns with internal sorting. Sortable headers cycle ascending/descending and publish aria-sort; loading and empty states are caller-provided slots."
          >
            <DataTable
              caption="Example streams"
              columns={galleryColumns}
              rows={galleryStreams}
              getRowKey={(row) => row.id}
            />
            <div className="mt-6 grid gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  Empty slot
                </p>
                <DataTable
                  caption="Empty streams table"
                  columns={galleryColumns}
                  rows={[]}
                  getRowKey={(row) => row.id}
                  emptyState={
                    <div className="rounded-2xl border border-slate-900 bg-slate-950/40 p-6 text-center text-sm text-slate-400">
                      No streams found for this address.
                    </div>
                  }
                />
              </div>
              <div>
                <p className="mb-2 text-xs font-semibold tracking-wider text-slate-500 uppercase">
                  Loading slot
                </p>
                <DataTable
                  caption="Loading streams table"
                  columns={galleryColumns}
                  rows={[]}
                  getRowKey={(row) => row.id}
                  loading
                  loadingState={
                    <div className="space-y-3 rounded-2xl border border-slate-900 bg-slate-950/40 p-6">
                      <Skeleton height="1.25rem" width="30%" rounded="sm" />
                      <Skeleton height="0.75rem" width="60%" rounded="sm" />
                    </div>
                  }
                />
              </div>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Alerts */}
          <GallerySection
            title="Alerts"
            description="Inline notification banners shown above the dashboard forms."
          >
            <div className="space-y-3">
              <div className="flex items-start gap-3 rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-4 text-sm text-emerald-300">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
                <p className="font-light">Stream created successfully. Tx abc123…</p>
              </div>
              <div className="flex items-start gap-3 rounded-xl border border-rose-500/20 bg-rose-500/5 p-4 text-sm text-rose-300">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                <p className="font-light">No stream found with id 42.</p>
              </div>
              <div className="flex items-start gap-3 rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-300">
                <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0" />
                <p className="font-light">Set NEXT_PUBLIC_STREAM_CONTRACT_ID before creating.</p>
              </div>
              <div className="flex items-start gap-3 rounded-xl border border-cyan-500/20 bg-cyan-500/5 p-4 text-sm text-cyan-300">
                <Info className="mt-0.5 h-5 w-5 shrink-0" />
                <p className="font-light">
                  Amounts are in the token&apos;s smallest unit (stroops).
                </p>
              </div>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Modal */}
          <GallerySection
            title="Modal dialog"
            description="A labelled modal dialog traps keyboard focus, restores it to its trigger, and closes with Escape."
          >
            <button
              type="button"
              onClick={() => setModalOpen(true)}
              className={cn(buttonBase, buttonVariants.primary, buttonSizes.sm)}
            >
              Review transaction
            </button>
            <Modal open={modalOpen} onOpenChange={setModalOpen} title="Review transaction">
              <p className="text-muted-foreground text-sm leading-relaxed font-light">
                Confirm the recipient and amount before submitting this transaction.
              </p>
              <div className="mt-6 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className={cn(buttonBase, buttonVariants.ghost, buttonSizes.sm)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className={cn(buttonBase, buttonVariants.primary, buttonSizes.sm)}
                >
                  Confirm transaction
                </button>
              </div>
            </Modal>
          </GallerySection>

          {/* -------------------------------------------------- Tooltips & popovers */}
          <GallerySection
            title="Tooltips & popovers"
            description="Reveal the full value of truncated addresses on hover or keyboard focus, or open a copyable panel."
          >
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-900 bg-slate-950/40 p-5">
                <h3 className="text-sm font-bold text-white">Tooltip</h3>
                <p className="mt-2 text-xs text-slate-400">
                  Hover or focus the truncated address to reveal its full value.
                </p>
                <Tooltip content={sampleContractAddress} side="top" align="start">
                  <span className="mt-4 max-w-full truncate font-mono text-sm text-cyan-300">
                    {formatAddress(sampleContractAddress, 6)}
                  </span>
                </Tooltip>
              </div>
              <div className="rounded-xl border border-slate-900 bg-slate-950/40 p-5">
                <h3 className="text-sm font-bold text-white">Popover</h3>
                <p className="mt-2 text-xs text-slate-400">
                  Open the panel to inspect and copy the full contract address.
                </p>
                <Popover
                  label="Full contract address"
                  trigger="Show full address"
                  triggerLabel="Show full contract address"
                  className="mt-4"
                >
                  <p className="font-mono text-xs break-all text-slate-200">
                    {sampleContractAddress}
                  </p>
                  <CopyValue value={sampleContractAddress} />
                </Popover>
              </div>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Surfaces */}
          <GallerySection
            title="Cards & surfaces"
            description="Panel, glass, and hover-lift containers used across the dashboard."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="border-border bg-card rounded-2xl border p-6">
                <h3 className="text-foreground text-sm font-bold">Panel card</h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed font-light">
                  Default container: <code className="font-mono">border-border</code> on{' '}
                  <code className="font-mono">bg-card</code>.
                </p>
              </div>
              <div className="glass rounded-2xl p-6">
                <h3 className="text-foreground text-sm font-bold">Glass card</h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed font-light">
                  Uses the <code className="font-mono">.glass</code> helper from globals.css.
                </p>
              </div>
              <div className="glass glass-hover cursor-pointer rounded-2xl p-6">
                <h3 className="text-foreground text-sm font-bold">Hover-lift card</h3>
                <p className="text-muted-foreground mt-2 text-sm leading-relaxed font-light">
                  <code className="font-mono">.glass-hover</code> — focus me with the mouse.
                </p>
              </div>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Typography */}
          <GallerySection
            title="Typography"
            description="Heading, label, body, and code styles used in pages and docs."
          >
            <div className="space-y-4">
              <h1 className="text-foreground text-3xl font-extrabold tracking-tight">Heading 1</h1>
              <h2 className="text-foreground text-2xl font-extrabold">Heading 2</h2>
              <h3 className="text-foreground text-sm font-bold">Card title</h3>
              <span className="text-muted-foreground block text-xs font-semibold tracking-wider uppercase">
                Field label
              </span>
              <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed font-light">
                Body copy is small, light, and muted-toned so dense financial UIs stay readable in
                both themes.
              </p>
              <pre className="border-border bg-secondary text-foreground/80 overflow-x-auto rounded-xl border p-4 font-mono text-xs leading-relaxed">
                {`import { StreamsClient } from '@stellar-starter-kit/sdk';`}
              </pre>
              <a
                href={REPO_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm text-cyan-400 transition-colors hover:text-cyan-300"
              >
                External link <ExternalLink className="h-3.5 w-3.5" />
              </a>
            </div>
          </GallerySection>

          {/* -------------------------------------------------- Formatted data */}
          <GallerySection
            title="Formatted data"
            description="Live output of the @stellar-starter-kit/utils helpers the dashboard renders."
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {(
                [
                  [
                    'formatAddress(GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ, 6)',
                    formatAddress('GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ', 6),
                  ],
                  ['formatTokenAmount(1_234_567n, 6)', formatTokenAmount(1_234_567n, 6)],
                  ['formatTokenAmount(123_456_789n, 7)', formatTokenAmount(123_456_789n, 7)],
                  [
                    'formatDuration(2 * 86_400 + 3 * 3_600 + 240)',
                    formatDuration(2 * 86_400 + 3 * 3_600 + 240),
                  ],
                  ['formatBps(2550)', formatBps(2550)],
                  ['formatBps(10_000)', formatBps(10_000)],
                ] as [string, string][]
              ).map(([expression, result]) => (
                <div
                  key={expression}
                  className="border-border bg-card flex items-center justify-between gap-4 rounded-xl border px-4 py-3"
                >
                  <code className="text-muted-foreground truncate font-mono text-xs">
                    {expression}
                  </code>
                  <span className="shrink-0 font-mono text-sm font-semibold text-cyan-300">
                    {result}
                  </span>
                </div>
              ))}
            </div>
          </GallerySection>
        </div>
      </main>

      <Footer />
    </div>
  );
}
