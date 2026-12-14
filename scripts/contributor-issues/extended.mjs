// Second contributor backlog batch: 110 scoped issues across the whole repo.
//
// Kept in one data-driven module so the creator stays idempotent and a new
// issue is one short entry. Labels stay inside .github/labels.yml and never
// carry a difficulty or points label.
import { issue } from './issue.mjs';

const AREAS = {
  contracts: ['area: contracts', 'Stellar Wave'],
  sdk: ['area: sdk', 'Stellar Wave'],
  hooks: ['area: hooks', 'Stellar Wave'],
  ui: ['area: ui', 'Stellar Wave'],
  wallets: ['area: wallets', 'Stellar Wave'],
  utils: ['area: utils', 'Stellar Wave'],
  web: ['area: web', 'Stellar Wave'],
  cli: ['area: cli', 'Stellar Wave'],
  testing: ['area: testing', 'Stellar Wave'],
  types: ['area: core', 'Stellar Wave'],
  config: ['area: config', 'Stellar Wave'],
  docs: ['Stellar Wave'],
  ci: ['area: config', 'Stellar Wave'],
};

const entries = [];

function i(title, area, type, stack, summary, criteria) {
  entries.push(
    issue(
      title,
      [`type: ${type}`, ...AREAS[area]],
      '## Summary',
      '',
      summary,
      '',
      '## Acceptance Criteria',
      '',
      ...criteria.map((criterion) => `- [ ] ${criterion}`),
      '',
      '## Tech Stack',
      '',
      stack,
    ),
  );
}

// Contracts ---------------------------------------------------------------- 22
i(
  'feat(stream): maintain a recipient stream index',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'A recipient that has no stream ids must scan events to find its streams. Store a per-recipient id vector and update it on create, transfer_recipient and close.',
  [
    'A `get_recipient_streams(recipient)` view returns the ids in creation order.',
    '`transfer_recipient` moves the id between the two recipient lists.',
    '`close_stream` removes the id; tests cover create, transfer and close.',
  ],
);
i(
  'feat(stream): add a claimable_batch view for many streams',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'A dashboard showing 20 streams calls `claimable` 20 times. Add `claimable_batch(ids)` that returns one value per id in request order.',
  [
    'Unknown ids return `None`; known ids return `Some(claimable)`.',
    'Paused streams return zero instead of failing the whole batch.',
    'Tests cover a mixed batch and an empty vector.',
  ],
);
i(
  'feat(stream): allow the sender to shorten a stream end time',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'A sender can reduce the total but cannot bring the end date forward. Add `shorten_stream(id, new_end)` that keeps the schedule valid and leaves vested funds claimable.',
  [
    '`new_end` must be after `start_time`, at or after the cliff, and earlier than the current end.',
    'The call is sender-only and emits a `StreamShortened` event.',
    'Tests cover a valid shortening, an end before the cliff, and an end after the current end.',
  ],
);
i(
  'feat(stream): record the creation time on the stream',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'The `Stream` struct has no creation timestamp, so a client cannot tell when an id was opened. Add `created_at` set from the ledger timestamp.',
  [
    '`created_at` is stored on creation and preserved by every update.',
    '`get_streams` and `get_stream` return the field.',
    'Tests assert it equals the ledger timestamp at creation.',
  ],
);
i(
  'feat(stream): add a preview_cancel view for the refund split',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'A sender cannot see how much a cancel refunds versus how much stays claimable. Add `preview_cancel(id)` returning the refund and the vested remainder.',
  [
    'Values match the balances after a real `cancel` in tests.',
    'Cancelled streams return zero refund instead of erroring.',
    'The fee and pause rules reuse the withdraw path.',
  ],
);
i(
  'test(stream): cover top_up after cancel and after end',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  '`top_up` has rejection paths for cancelled and completed streams. Pin both down so a future refactor cannot silently accept a late deposit.',
  [
    'A cancelled stream returns `AlreadyCancelled` and moves no tokens.',
    'A stream past its end returns `StreamCompleted`.',
    'A valid top-up after the start but before the end still succeeds.',
  ],
);
i(
  'test(stream): cover transfer_recipient before start and after end',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'Recipient hand-off is only tested mid-stream. Add boundary cases so a completed or not-yet-started stream cannot lose funds.',
  [
    'A pre-start transfer keeps the new recipient eligible for the full amount.',
    'An after-end transfer of an unwithdrawn balance succeeds.',
    'A transfer to the current recipient returns `SameRecipient`.',
  ],
);
i(
  'test(stream): cover metadata length limits at the byte boundary',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'The label and reference limits are byte-based. Multi-byte UTF-8 input can pass a character count and fail the contract.',
  [
    'A 64-byte label succeeds and a 65-byte label returns `MetadataTooLong`.',
    'A 128-byte reference succeeds and a 129-byte reference fails.',
    'A multi-byte label at the limit is accepted and stored intact.',
  ],
);
i(
  'test(stream): cover a full create_streams batch with distinct recipients',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'Batch tests reuse few addresses. Add a batch at `MAX_BATCH` with a unique recipient per entry to catch index or encoding mistakes.',
  [
    'Every created stream maps to the intended recipient and amount.',
    'The returned ids are strictly increasing and in input order.',
    'The sender is debited exactly the sum of the batch.',
  ],
);
i(
  'test(stream): assert get_streams bumps every entry TTL',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  '`get_streams` should extend each persistent entry it reads. No test measures that today.',
  [
    'Each requested stream entry has a later live-until ledger after the call.',
    'Missing ids do not cause a panic or a write.',
    'An empty id vector leaves the instance TTL unchanged.',
  ],
);
i(
  'feat(escrow): add a batch read for escrows',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'An escrow inbox reads one record per call. Add `get_escrows(ids)` returning `Vec<Option<Escrow>>` in request order.',
  [
    'Unknown ids return `None` and do not panic.',
    'The batch bumps the TTL of every found record.',
    'Tests cover a mixed batch and an empty vector.',
  ],
);
i(
  'feat(escrow): record the caller that finalized an escrow',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'After release or refund the record does not say who acted, so an audit must decode events. Store the final caller on the escrow.',
  [
    'A new optional `finalized_by` field is set by release, refund and cancel.',
    'The field stays `None` for a created or funded escrow.',
    'Tests cover release by payer, refund by payee, and cancellation.',
  ],
);
i(
  'feat(escrow): allow the payer to replace the arbiter before funding',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'An arbiter cannot be changed after creation. Allow the payer to set a new arbiter only while the escrow is still `Created`.',
  [
    'The call is payer-only and rejects any status other than `Created`.',
    'The new arbiter address must differ from the payer and payee.',
    'An `ArbiterChanged` event reports the old and new address.',
  ],
);
i(
  'test(escrow): cover funding an escrow twice',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'The second `fund_escrow` must not pull tokens again. Add the test so a status-check regression fails loudly.',
  [
    'The second call returns `InvalidStateTransition`.',
    'The payer balance decreases only once.',
    'The escrow amount and status are unchanged.',
  ],
);
i(
  'test(escrow): cover release after refund and refund after release',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'Finalized escrows must reject the opposite action. Both orders are untested.',
  [
    'Releasing a refunded escrow returns `AlreadyFinalized`.',
    'Refunding a released escrow returns `AlreadyFinalized`.',
    'Neither call moves tokens after finalization.',
  ],
);
i(
  'test(escrow): cover milestone index and double-release errors',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'Milestone release has two error paths that are easy to mix up. Add tests for an out-of-range index and a repeated release.',
  [
    'Index equal to the milestone count returns `MilestoneIndexOutOfRange`.',
    'Releasing the same index twice returns `MilestoneAlreadyReleased`.',
    'The unreleased balance is unchanged after both rejections.',
  ],
);
i(
  'feat(splits): add a batch read for split configurations',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  'A splits dashboard reads each configuration separately. Add `get_splits(ids)` returning `Vec<Option<Split>>` in request order.',
  [
    'Unknown ids return `None` and do not panic.',
    'Each found configuration bumps its TTL.',
    'Tests cover a mixed batch and an empty vector.',
  ],
);
i(
  'feat(splits): add a get_recipient_shares view for one split',
  'contracts',
  'feature',
  'Rust, soroban-sdk 27, wasm32v1-none',
  '`recipient_share` returns one preview amount, not the configured weight. Expose the share vector next to the recipients.',
  [
    'The view returns the shares in recipient order.',
    'An unknown split returns `None`.',
    'Tests compare the view with the stored configuration after `update_shares`.',
  ],
);
i(
  'test(splits): cover update_shares after a zero-amount distribution',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'A zero-amount `distribute` should still lock the configuration. Confirm the rule so a free call cannot bypass immutability.',
  [
    '`update_shares` after a zero-amount distribution is rejected.',
    'The original configuration is unchanged.',
    'A later non-zero distribution still pays the original recipients.',
  ],
);
i(
  'test(splits): cover a one-recipient split with a prime amount',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'A single-recipient split should pay the whole amount with no dust logic. Add the test before changing the rounding path.',
  [
    'The sole recipient receives exactly the distributed amount.',
    'The contract retains no token balance afterwards.',
    'The `recipient_share` preview matches the transfer.',
  ],
);
i(
  'feat(contracts): share one event-decoding test helper',
  'contracts',
  'refactor',
  'Rust, soroban-sdk 27 testutils',
  'Each crate decodes events with its own hand-written loop. Move one helper into `contracts/test-support` and use it in all three suites.',
  [
    'A single helper returns the events of a given topic pair.',
    'The three crates import it instead of duplicating the loop.',
    'All existing event assertions still pass.',
  ],
);
i(
  'test(contracts): pin every error code number in a table test',
  'contracts',
  'test',
  'Rust, soroban-sdk 27 testutils',
  'The numeric error codes are part of the public API. Add a table test per crate so an enum reorder cannot change them silently.',
  [
    'Every `StreamError`, `EscrowError` and `SplitError` variant maps to its documented number.',
    'The retired escrow code 2 is documented as unused.',
    'A new variant without a table entry fails the test.',
  ],
);

// SDK --------------------------------------------------------------------- 17
i(
  'feat(sdk): add a claimableBatch read',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'The contract will expose `claimable_batch`. Add a typed read so a dashboard fetches a whole inbox in one simulation.',
  [
    '`claimableBatch(ids)` returns a `bigint | null` per id in order.',
    'An empty input throws a clear validation error before any RPC call.',
    'Tests cover mixed known and unknown ids.',
  ],
);
i(
  'feat(sdk): add a setMetadata write',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  '`set_metadata` exists on the contract but has no client method. Add it for sender-side label and reference edits.',
  [
    '`setMetadata({ id, sender, label, reference })` encodes the method and arguments.',
    'Label and reference limits are checked before simulation.',
    'Typed errors cover `MetadataTooLong` and `AlreadyCancelled`.',
  ],
);
i(
  'feat(sdk): add getUnvested and previewWithdraw reads',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'The contract exposes `unvested` and `preview_withdraw`, but the client only reads `claimable` and `vested`.',
  [
    '`getUnvested(id)` returns a bigint.',
    '`previewWithdraw(id)` returns gross, fee and net as bigints.',
    'Both accept a `bigint | number | string` id and an AbortSignal.',
  ],
);
i(
  'feat(sdk): add getSplit to SplitsClient',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  '`SplitsClient` can create and distribute but cannot read a configuration back.',
  [
    '`getSplit(id)` simulates `get_split` and returns a normalized split or null.',
    'The raw response is validated before normalization.',
    'Tests use the recorded RPC fixture harness.',
  ],
);
i(
  'feat(sdk): add distribute to SplitsClient',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'The splits client has no write path, so the dashboard still needs a hand-built transaction.',
  [
    '`distribute({ splitId, from, token, amount })` prepares, signs, submits and polls.',
    'It accepts `WriteOptions`, including `simulateOnly` and `maxFee`.',
    'Tests assert the encoded method name and argument order.',
  ],
);
i(
  'feat(sdk): validate duplicate recipients in createSplit',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'The contract rejects duplicate recipients, but the client sends the transaction first. Validate locally to save a wallet prompt.',
  [
    'Duplicates throw a typed validation error before simulation.',
    'Zero shares and mismatched vector lengths are rejected too.',
    'A valid configuration still reaches the transport.',
  ],
);
i(
  'feat(sdk): add cancelEscrow and refundEscrow writes',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  '`EscrowClient` covers creation and release but not the two refund paths.',
  [
    '`cancelEscrow(id, caller)` and `refundEscrow(id, caller)` encode the caller address.',
    'Contract errors map to `EscrowError.code`.',
    'Tests cover a successful call and an `AlreadyFinalized` rejection.',
  ],
);
i(
  'sdk: add a describeError helper for user-facing text',
  'sdk',
  'feature',
  'TypeScript 6, Vitest',
  'Every caller writes its own switch over `StreamsError` and `EscrowError` codes. Add one helper that returns a short, safe message.',
  [
    'Known codes return a fixed English message.',
    'Unknown codes fall back to the original message without leaking internals.',
    'Tests cover stream, split and escrow codes.',
  ],
);
i(
  'fix(sdk): include the failing RPC URL in transport errors',
  'sdk',
  'bug',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'With failover enabled, an error does not say which endpoint failed, which makes logs hard to read.',
  [
    'Transport errors carry the endpoint URL that produced them.',
    'A failover retry adds the next endpoint to the message.',
    'Tests cover a failure on the first and on the last endpoint.',
  ],
);
i(
  'fix(sdk): stop event pagination when a page adds no new ids',
  'sdk',
  'bug',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'A cursor page that repeats only seen ids can loop until the lookback ends. Break when a page contributes nothing.',
  [
    'A repeated page stops the scan and returns the ids found so far.',
    'The returned cursor still resumes after the last scanned ledger.',
    'Tests cover a full duplicate page and a partially new page.',
  ],
);
i(
  'test(sdk): cover listStreams with an empty event page',
  'sdk',
  'test',
  'TypeScript 6, Vitest',
  'An address with no events must return an empty list and a cursor, not throw.',
  [
    'The result has an empty ids array.',
    'The cursor is usable for the next call.',
    'A second call from that cursor also returns cleanly.',
  ],
);
i(
  'test(sdk): cover getTokenMetadata for a 6-decimal token',
  'sdk',
  'test',
  'TypeScript 6, Vitest',
  'Most fixtures use 7 decimals. Add a 6-decimal token so scaling bugs cannot hide.',
  [
    'The returned decimals and symbol match the fixture.',
    'A missing `decimals` field raises a typed error.',
    'A non-contract id is rejected before simulation.',
  ],
);
i(
  'test(sdk): cover maxFee rejection before signing',
  'sdk',
  'test',
  'TypeScript 6, Vitest',
  'The fee cap must stop a write before the wallet prompt, not after submission.',
  [
    'A simulated fee above `maxFee` throws without calling the signer.',
    'A fee equal to the cap is allowed.',
    'The error names the observed and allowed fee.',
  ],
);
i(
  'perf(sdk): cache token metadata per client',
  'sdk',
  'performance',
  'TypeScript 6, Vitest',
  'A listing calls `getTokenMetadata` once per stream even when all streams share one token.',
  [
    'Repeated reads for the same token hit the transport once per client.',
    'The cache can be invalidated explicitly.',
    'Tests measure one transport call for three reads.',
  ],
);
i(
  'feat(sdk): accept a string fee in WriteOptions',
  'sdk',
  'feature',
  'TypeScript 6, Vitest',
  'Callers must convert stroop fees to a number, which loses precision above 2^53. Accept a decimal string as well.',
  [
    'A string fee is parsed and validated as a positive integer.',
    'Numbers keep working unchanged.',
    'An invalid string throws before simulation.',
  ],
);
i(
  'test(sdk): cover failover when the first endpoint times out',
  'sdk',
  'test',
  'TypeScript 6, Vitest',
  'Failover is tested for an immediate error. Add a timeout on the first endpoint to prove the pipeline moves on.',
  [
    'The second endpoint serves the request.',
    'A failover event reports the timed-out URL.',
    'A timeout on every endpoint throws one aggregated error.',
  ],
);

i(
  'feat(sdk): add a getLatestLedger read',
  'sdk',
  'feature',
  'TypeScript 6, @stellar/stellar-sdk 14, Vitest',
  'Callers cannot tell how far behind a cached event cursor is. Expose the transport ledger height through the client.',
  [
    '`getLatestLedger()` returns the sequence and close time.',
    'It uses the active endpoint and respects the request timeout.',
    'Tests cover a failover to the second endpoint.',
  ],
);

// Hooks -------------------------------------------------------------------- 9
i(
  'feat(hooks): add useCreateStream',
  'hooks',
  'feature',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'Creation is only a client call. Add a mutation hook with the same status and abort shape as the existing mutations.',
  [
    'The hook exposes `status`, `error`, `result` and a `create` function.',
    'A late resolution after unmount is ignored.',
    'Tests cover success, a typed contract error and an abort.',
  ],
);
i(
  'feat(hooks): add useWithdrawStream',
  'hooks',
  'feature',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'Withdrawal has no dedicated hook, so pages duplicate the mutation plumbing.',
  [
    'The hook accepts a stream id and write options.',
    'The result keeps the transaction hash and the withdrawn amount.',
    'Tests cover a paused stream rejection.',
  ],
);
i(
  'feat(hooks): add useCancelStream',
  'hooks',
  'feature',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'Cancellation is a sender action with no hook.',
  [
    'The hook follows the existing mutation result shape.',
    'It accepts an AbortSignal and cancels the pending call.',
    'Tests cover success and an `AlreadyCancelled` error.',
  ],
);
i(
  'feat(hooks): add a status filter to useStreams',
  'hooks',
  'feature',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'The listing hook returns every stream, so a page filters in memory. Let the caller ask for one status.',
  [
    'An optional `status` filter is applied after normalization.',
    'An empty result keeps the previous cursor behaviour.',
    'Tests cover each status and no filter.',
  ],
);
i(
  'feat(hooks): add useStreamConfig',
  'hooks',
  'feature',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'Every page reads the admin, treasury and fee through its own effect. Add one cached config hook.',
  [
    'The hook returns `config`, `loading` and `error`.',
    'Two consumers in one render tree share a single RPC read.',
    'Tests cover a null config from an uninitialized contract.',
  ],
);
i(
  'fix(hooks): reset mutation state when the input changes',
  'hooks',
  'bug',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'A failed mutation keeps its error after the caller switches to another stream id, so the wrong error shows.',
  [
    'Changing the id clears `error` and `result`.',
    'An in-flight request for the old id is ignored.',
    'Tests cover the switch before and after resolution.',
  ],
);
i(
  'fix(hooks): stop polling after a stream is cancelled',
  'hooks',
  'bug',
  'React 19, TypeScript 6, Vitest + Testing Library',
  'A cancelled stream cannot vest further, but the poll continues until unmount. Stop it once the status is final.',
  [
    'No request is scheduled after a cancelled or completed status.',
    'A later manual refresh still works.',
    'Tests advance fake timers and assert the request count.',
  ],
);
i(
  'test(hooks): cover unmount during a pending mutation',
  'hooks',
  'test',
  'React 19, Vitest + Testing Library',
  'A wallet prompt can resolve after the page is gone. Prove the hook does not set state then.',
  [
    'No React warning is logged after unmount.',
    'The abort signal is passed to the client call.',
    'The promise still resolves for a caller that awaits it.',
  ],
);
i(
  'test(hooks): cover a pollMs change without remounting',
  'hooks',
  'test',
  'React 19, Vitest + Testing Library',
  'The interval must follow a new `pollMs` value and clear the old timer.',
  [
    'Changing from 5s to 1s takes effect on the next tick.',
    'Only one timer remains active.',
    'Setting `pollMs` to zero stops polling.',
  ],
);

// UI ----------------------------------------------------------------------- 8
i(
  'feat(ui): add a Pagination primitive',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'Cursor-based pages each build their own previous/next controls. Add one primitive with a disabled state.',
  [
    'The component supports previous, next and a page label.',
    'Buttons are disabled when the matching handler is absent.',
    'Keyboard focus and aria labels are covered by a test.',
  ],
);
i(
  'feat(ui): add a CopyButton primitive',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'The app has one copy button in `apps/web`. Move the behaviour into a reusable primitive with a copied state.',
  [
    'A successful copy shows a short confirmation.',
    'A clipboard rejection shows an error state instead of throwing.',
    'The existing app copy button uses the primitive.',
  ],
);
i(
  'feat(ui): add a DescriptionList primitive',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'Stream and escrow pages repeat the same label/value markup. Add a small definition-list component.',
  [
    'The component accepts items with a label and a React node value.',
    'Long values wrap without pushing the label away.',
    'A test checks the rendered terms and descriptions.',
  ],
);
i(
  'feat(ui): add an InlineCode component',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'Contract ids and hashes are styled ad hoc. Add a monospace inline component with a copy action slot.',
  [
    'The component truncates long values with a title attribute.',
    'It accepts an optional trailing action.',
    'A test covers short, long and empty values.',
  ],
);
i(
  'feat(ui): add a Timeline component',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'Stream history and escrow milestones need an ordered list with states. Add a small timeline primitive.',
  [
    'Items support done, current and pending states.',
    'The markup exposes an ordered list to assistive tech.',
    'A test checks the state classes and order.',
  ],
);
i(
  'feat(ui): add a NetworkBadge component',
  'ui',
  'feature',
  'React 19, TypeScript 6, Tailwind CSS 4, Vitest',
  'The network name is printed as plain text in several places. Add a badge with a colour per network.',
  [
    'Local, testnet and mainnet each get a distinct style.',
    'An unknown network falls back to a neutral badge.',
    'The badge text comes from the caller, not a hard-coded table.',
  ],
);
i(
  'test(ui): cover the Modal focus trap',
  'ui',
  'test',
  'React 19, Vitest + Testing Library',
  'The modal moves focus on open but no test proves focus stays inside it.',
  [
    'Tab from the last element wraps to the first.',
    'Escape closes the modal and restores focus to the trigger.',
    'A test covers a modal with a single focusable element.',
  ],
);
i(
  'test(ui): cover disabled states for every primitive',
  'ui',
  'test',
  'React 19, Vitest + Testing Library',
  'Disabled styling and aria attributes are only tested for the button.',
  [
    'Input, Select and DataTable expose disabled semantics.',
    'A disabled control does not call its handler.',
    'The test uses one shared table of primitives.',
  ],
);

// Wallets ------------------------------------------------------------------ 7
i(
  'feat(wallets): expose the active adapter id in context',
  'wallets',
  'feature',
  'React 19, TypeScript 6, Vitest',
  'A page cannot tell which wallet is connected, so it cannot show a matching icon or help text.',
  [
    'The context exposes `activeAdapterId` and a display name.',
    'Disconnecting clears both fields.',
    'Tests cover selection and disconnect.',
  ],
);
i(
  'feat(wallets): add a disconnect method to the context',
  'wallets',
  'feature',
  'React 19, TypeScript 6, Vitest',
  'Clearing the session currently needs the adapter directly. Add one provider-level disconnect call.',
  [
    'The call clears the stored session and resets the connection state.',
    'It is safe to call when no wallet is connected.',
    'Tests cover a connected and a disconnected provider.',
  ],
);
i(
  'fix(wallets): clear the session when the network changes',
  'wallets',
  'bug',
  'React 19, TypeScript 6, Vitest',
  'A session authorized for testnet stays in storage after the app switches to mainnet.',
  [
    'A passphrase change clears the persisted session.',
    'A later connect call starts from a clean state.',
    'Tests cover a same-network reload that keeps the session.',
  ],
);
i(
  'test(wallets): cover Albedo signing a Soroban auth entry',
  'wallets',
  'test',
  'TypeScript 6, Vitest',
  'The Albedo adapter has a conformance test but no auth-entry path test.',
  [
    'A valid auth entry is passed to the adapter unchanged.',
    'A rejected prompt becomes a typed rejection error.',
    'The test does not need a browser extension.',
  ],
);
i(
  'test(wallets): cover adapter fallback when the first fails to load',
  'wallets',
  'test',
  'TypeScript 6, Vitest',
  'A broken extension should not block another installed wallet.',
  [
    'The provider tries the next available adapter.',
    'The first adapter reports its load error once.',
    'The test asserts the selected adapter id.',
  ],
);
i(
  'test(wallets): cover the watch adapter rejecting a signature request',
  'wallets',
  'test',
  'TypeScript 6, Vitest',
  'The read-only adapter must fail every write with a clear error.',
  [
    'Signing a transaction throws a typed unsupported error.',
    'Signing an auth entry throws the same error type.',
    'The connection state stays read-only.',
  ],
);
i(
  'feat(wallets): add an isAvailable check to every adapter',
  'wallets',
  'feature',
  'TypeScript 6, Vitest',
  'Adapters detect availability in different ways. Give the interface one method so the provider can list usable wallets.',
  [
    'Every adapter implements `isAvailable()`.',
    'The provider filters the registry with it.',
    'Tests cover an available, an unavailable and a throwing check.',
  ],
);

// Utils -------------------------------------------------------------------- 9
i(
  'feat(utils): add a percent helper for vesting progress',
  'utils',
  'feature',
  'TypeScript 6, Vitest',
  'Pages compute a percentage by hand and can divide by zero on an empty stream.',
  [
    '`vestingPercent(vested, total)` returns 0 for a zero total.',
    'The result is clamped between 0 and 100.',
    'Tests cover 0, 50, 100 and an over-vested input.',
  ],
);
i(
  'feat(utils): add a short address formatter',
  'utils',
  'feature',
  'TypeScript 6, Vitest',
  'Every table truncates addresses with its own slice logic.',
  [
    '`shortAddress(address, head?, tail?)` returns `GABC...WXYZ`.',
    'A value shorter than the two halves is returned unchanged.',
    'Tests cover a contract id and a non-address string.',
  ],
);
i(
  'feat(utils): add a YYYY-MM-DD date parser',
  'utils',
  'feature',
  'TypeScript 6, Vitest',
  'Date inputs return a plain date string, while stream schedules use unix seconds.',
  [
    '`parseDateInput` returns whole seconds for a valid date.',
    'It rejects an impossible date such as February 30.',
    'Tests cover a leap day and a timezone-independent result.',
  ],
);
i(
  'feat(utils): add a duration breakdown helper',
  'utils',
  'feature',
  'TypeScript 6, Vitest',
  'A single duration string cannot fill a countdown with days, hours and minutes.',
  [
    '`breakDownDuration` returns days, hours, minutes and seconds.',
    'The parts always sum back to the input.',
    'Tests cover zero, one second and a multi-year value.',
  ],
);
i(
  'fix(utils): reject negative values in formatDuration',
  'utils',
  'bug',
  'TypeScript 6, Vitest',
  'A negative schedule difference currently formats as a positive duration, which hides bad input.',
  [
    'A negative input throws a typed range error.',
    'Zero still formats as `0s`.',
    'A test covers `-1`.',
  ],
);
i(
  'fix(utils): clamp progress between zero and one hundred',
  'utils',
  'bug',
  'TypeScript 6, Vitest',
  'Paused and over-vested streams can produce progress outside 0-100.',
  [
    'A value above the total clamps to 100.',
    'A negative vested value clamps to 0.',
    'The result keeps the existing rounding rule.',
  ],
);
i(
  'test(utils): cover i128 maximum and minimum values',
  'utils',
  'test',
  'TypeScript 6, Vitest',
  'Formatting is tested with normal balances, not with the contract limits.',
  [
    '`formatTokenAmount` handles `2^127 - 1` and `-(2^127)`.',
    '`parseTokenAmount` round-trips the maximum.',
    'No test path uses Number precision.',
  ],
);
i(
  'test(utils): cover leap-year and month-length durations',
  'utils',
  'test',
  'TypeScript 6, Vitest',
  'Month and year formatting must not assume 30-day months.',
  [
    'A 366-day duration and a 365-day duration both format correctly.',
    'A duration across February 29 keeps the expected seconds.',
    'Tests do not depend on the machine timezone.',
  ],
);
i(
  'perf(utils): memoize locale number formatters',
  'utils',
  'performance',
  'TypeScript 6, Vitest',
  'A table creates one `Intl.NumberFormat` per cell. Build it once per locale and options pair.',
  [
    'Repeated calls with the same locale reuse one formatter.',
    'Output is byte-identical to the current helper.',
    'A benchmark records the improvement in the PR.',
  ],
);

// Web ---------------------------------------------------------------------- 12
i(
  'feat(web): add an escrow list page',
  'web',
  'feature',
  'Next.js 16, React 19, TypeScript 6, Tailwind CSS 4',
  'The dashboard can look up one escrow but has no index. Add `/escrow` listing recent ids with status.',
  [
    'The page reads ids from events through the SDK.',
    'Each row links to the existing escrow detail view.',
    'Empty and error states are rendered.',
  ],
);
i(
  'feat(web): add a network badge to the header',
  'web',
  'feature',
  'Next.js 16, React 19, Tailwind CSS 4',
  'A user can mistake testnet funds for mainnet funds. Show the configured network in the header.',
  [
    'The badge reads the parsed environment, not `process.env` directly.',
    'Mainnet uses a distinct warning colour.',
    'The header keeps its current layout on small screens.',
  ],
);
i(
  'feat(web): add a stream lookup by URL parameter',
  'web',
  'feature',
  'Next.js 16, React 19, TypeScript 6',
  'A shared link should open the stream without pasting the id into a form.',
  [
    '`/streams?id=123` loads that stream on first render.',
    'An invalid id shows a validation message, not a crash.',
    'The current lookup form still works.',
  ],
);
i(
  'feat(web): add a transaction status stepper',
  'web',
  'feature',
  'Next.js 16, React 19, Tailwind CSS 4',
  'The SDK reports prepare, sign, submit and poll states that the UI does not show.',
  [
    'The stepper follows the `onStatusChange` callback.',
    'A failure marks the current step and leaves the earlier ones complete.',
    'The component is hidden when a write is idle.',
  ],
);
i(
  'feat(web): show the contract version in the footer',
  'web',
  'feature',
  'Next.js 16, React 19, TypeScript 6',
  'An operator cannot see which contract version the app talks to.',
  [
    'The footer reads the version view once per request.',
    'A missing version shows `unknown`.',
    'The value is not fetched on every client render.',
  ],
);
i(
  'feat(web): add a status filter to the streams table',
  'web',
  'feature',
  'Next.js 16, React 19, Tailwind CSS 4',
  'A long list mixes scheduled, running, cancelled and completed streams.',
  [
    'The filter offers all four statuses and an all option.',
    'The chosen filter is kept in the URL.',
    'The list shows a clear empty state per filter.',
  ],
);
i(
  'feat(web): add a countdown to the escrow deadline',
  'web',
  'feature',
  'Next.js 16, React 19, TypeScript 6',
  'A payer must know when a funded escrow becomes refundable.',
  [
    'The countdown updates once a minute and stops at zero.',
    'It is server-render safe and has no hydration mismatch.',
    'A finalized escrow hides the countdown.',
  ],
);
i(
  'feat(web): add a copy-link action on the stream page',
  'web',
  'feature',
  'Next.js 16, React 19, Tailwind CSS 4',
  'Sharing a stream requires copying the address bar. Add a button that copies the canonical stream URL.',
  [
    'The copied URL includes the stream id.',
    'Success and failure are announced to the user.',
    'The action does not submit the surrounding form.',
  ],
);
i(
  'fix(web): reset form errors when an input changes',
  'web',
  'bug',
  'Next.js 16, React 19, TypeScript 6',
  'A validation error stays visible after the user fixes the field.',
  [
    'Editing a field clears its own error.',
    'A server error stays until the next submit.',
    'The test covers amount, recipient and end date.',
  ],
);
i(
  'fix(web): keep the wallet connection across route changes',
  'web',
  'bug',
  'Next.js 16, React 19, TypeScript 6',
  'The provider remounts on navigation in some layouts, so the wallet reconnects or resets.',
  [
    'The provider sits above the router change.',
    'Navigating between streams and escrow keeps the address.',
    'A full reload still restores the stored session.',
  ],
);
i(
  'test(web): cover the cancel flow with a fake client',
  'web',
  'test',
  'Next.js 16, Vitest + Testing Library',
  'The create and withdraw flows have tests; cancel does not.',
  [
    'A confirmed cancel calls the fake client once.',
    'A rejected cancel shows the contract message.',
    'The confirm dialog blocks a double submit.',
  ],
);
i(
  'test(web): cover unknown stream ids with a not-found page',
  'web',
  'test',
  'Next.js 16, Vitest + Testing Library',
  'A missing id must render a helpful page, not an empty table.',
  [
    'The page shows the requested id and a back link.',
    'The error boundary is not triggered.',
    'A malformed id is rejected before the client call.',
  ],
);

// CLI ---------------------------------------------------------------------- 8
i(
  'feat(cli): add a cancel command',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'The CLI can create, show and withdraw, but not cancel a stream.',
  [
    '`streams cancel <id>` sends the cancel write.',
    '`--dry-run` simulates without signing.',
    'The command prints the transaction hash.',
  ],
);
i(
  'feat(cli): add a list command for one recipient',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'There is no way to list streams from the terminal.',
  [
    '`streams list <address>` prints id, amount, status and end time.',
    '`--json` emits machine-readable output.',
    'An address with no streams exits with code 0.',
  ],
);
i(
  'feat(cli): add a splits create command',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'Splits can only be created from code today.',
  [
    'The command accepts repeated `--recipient` and `--share` flags.',
    'It rejects mismatched lengths before connecting.',
    'It prints the new split id from the event.',
  ],
);
i(
  'feat(cli): add an escrow create command',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'The escrow contract has no terminal entry point.',
  [
    'The command takes payee, arbiter, token, amount and deadline.',
    'It rejects a deadline in the past locally.',
    'A successful run prints the escrow id and hash.',
  ],
);
i(
  'feat(cli): add a config command to print resolved settings',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'Debugging a failed command starts with guessing which RPC URL and contract id were used.',
  [
    '`streams config` prints network, passphrase, RPC URL and contract ids.',
    'Secret keys are never printed.',
    '`--json` emits the same data as an object.',
  ],
);
i(
  'feat(cli): add a --network override',
  'cli',
  'feature',
  'TypeScript 6, Node.js 22, Vitest',
  'Switching networks means editing the environment file.',
  [
    '`--network testnet` selects the matching preset for one run.',
    'An unknown name exits with a clear message and code 2.',
    'The override wins over the environment value.',
  ],
);
i(
  'test(cli): cover invalid amount and timestamp input',
  'cli',
  'test',
  'TypeScript 6, Vitest',
  'The CLI parses user input directly. Add a table of bad values.',
  [
    'Zero, negative and non-numeric amounts are rejected.',
    'A malformed ISO timestamp is rejected.',
    'Each case exits non-zero without a stack trace.',
  ],
);
i(
  'docs(cli): add a command reference page',
  'cli',
  'documentation',
  'Markdown',
  'The CLI has no reference page, so flags are only discoverable from `--help`.',
  [
    'Every command and flag is documented with an example.',
    'The page is linked from the docs index.',
    '`--dry-run` and `--json` behaviour is explained.',
  ],
);

// Testing ------------------------------------------------------------------ 5
i(
  'feat(testing): add a deterministic clock to the fake transport',
  'testing',
  'feature',
  'TypeScript 6, Vitest',
  'Fixtures use the wall clock, so a vesting test can flake near a boundary.',
  [
    'The fake transport exposes `setLedgerTime(timestamp)`.',
    'Ledger responses use that time until it changes.',
    'Tests no longer call `Date.now` directly.',
  ],
);
i(
  'feat(testing): add a fake Horizon server',
  'testing',
  'feature',
  'TypeScript 6, Vitest',
  'The activity page reads Horizon, but the testing package only fakes Soroban RPC.',
  [
    'The fake serves account and payments pages.',
    'It supports an empty account response.',
    'A worked example is added to the testing README.',
  ],
);
i(
  'feat(testing): add split and escrow schedule fixtures',
  'testing',
  'feature',
  'TypeScript 6, Vitest',
  'Only stream fixtures exist, so splits and milestone tests build objects by hand.',
  [
    'Fixtures cover a 3-recipient split and a partial milestone schedule.',
    'Every fixture is valid under the runtime guards.',
    'Tests cover the fixture builders themselves.',
  ],
);
i(
  'test(testing): cover transport failure injection',
  'testing',
  'test',
  'TypeScript 6, Vitest',
  'A consumer needs to force a timeout or a simulation error. Prove the injection hooks work.',
  [
    'A forced timeout rejects with the timeout error.',
    'A forced simulation error returns a diagnostic response.',
    'The fake can be reset to a healthy state.',
  ],
);
i(
  'docs: document the testing package harness API',
  'testing',
  'documentation',
  'Markdown',
  'The README shows one example, but not the transport, fixtures or failure hooks.',
  [
    'Each exported helper has a short section and a code block.',
    'The page explains how to reset state between tests.',
    'It is linked from the docs index.',
  ],
);

// Types and config --------------------------------------------------------- 7
i(
  'feat(types): add a runtime guard for StreamConfig',
  'types',
  'feature',
  'TypeScript 6, Vitest',
  '`Stream` has a guard but configuration responses are cast without a check.',
  [
    '`isStreamConfig` validates admin, treasury and fee fields.',
    '`normalizeConfig` throws `ContractResponseError` on a mismatch.',
    'Tests cover a missing field and a wrong fee type.',
  ],
);
i(
  'feat(types): brand contract ids in public params',
  'types',
  'feature',
  'TypeScript 6, Vitest',
  'A `ContractId` brand exists but public parameter types still accept plain strings.',
  [
    'Create and read params use the branded id type.',
    'A plain string needs an explicit cast or a parser.',
    'Existing call sites typecheck without behaviour changes.',
  ],
);
i(
  'fix(types): reject NaN and Infinity in amount normalizers',
  'types',
  'bug',
  'TypeScript 6, Vitest',
  'A numeric amount of `NaN` passes a truthiness check and reaches the SDK encoder.',
  [
    '`NaN`, `Infinity` and `-Infinity` throw a typed error.',
    'Integer strings still parse.',
    'Tests cover each non-finite value.',
  ],
);
i(
  'fix(config): reject non-http RPC URLs',
  'config',
  'bug',
  'TypeScript 6, Vitest',
  'An environment value such as `testnet` produces a confusing fetch error later.',
  [
    'Parsing requires an `http:` or `https:` URL.',
    'A trailing slash is trimmed once.',
    'The error names the variable, not just the value.',
  ],
);
i(
  'feat(config): add a network passphrase lookup helper',
  'config',
  'feature',
  'TypeScript 6, Vitest',
  'Passphrases are repeated in scripts and tests.',
  [
    '`passphraseFor(network)` returns the canonical string.',
    'An unknown network throws a typed error.',
    'Existing network presets use the helper.',
  ],
);
i(
  'test(types): cover normalizeStream with extra response fields',
  'types',
  'test',
  'TypeScript 6, Vitest',
  'A future contract field must not break normalization.',
  [
    'Unknown fields are ignored.',
    'Known fields keep their values.',
    'The test uses a realistic raw response.',
  ],
);
i(
  'test(config): cover every network preset',
  'config',
  'test',
  'TypeScript 6, Vitest',
  'Only testnet is covered in detail.',
  [
    'Local, testnet and mainnet presets are asserted.',
    'Each preset has a matching passphrase.',
    'An invalid network name is rejected.',
  ],
);

// Docs and CI -------------------------------------------------------------- 6
i(
  'docs: add an SDK error-code table',
  'docs',
  'documentation',
  'Markdown',
  'Error codes are spread across contract docs and source. Add one table an integrator can map to a message.',
  [
    'Every stream, split and escrow code is listed with its number and cause.',
    'The table marks codes that are defined but never returned.',
    'It is linked from the SDK guide.',
  ],
);
i(
  'docs: add a storage rent and TTL guide',
  'docs',
  'documentation',
  'Markdown',
  'Operators need to know what expires and when to bump an entry.',
  [
    'The guide explains the threshold and limit constants per contract.',
    'It shows how to read the live-until ledger.',
    'It covers what happens after an entry expires.',
  ],
);
i(
  'docs: add a contract upgrade and versioning checklist',
  'docs',
  'documentation',
  'Markdown',
  'There is no documented path for a new contract version or a storage migration.',
  [
    'The page covers the version view and SDK compatibility check.',
    'It lists the steps to deploy and migrate state.',
    'It warns that the current contracts are not upgradeable.',
  ],
);
i(
  'docs: add a TRY_AGAIN_LATER troubleshooting entry',
  'docs',
  'documentation',
  'Markdown',
  'The error is mentioned in the README but has no cause-and-fix entry.',
  [
    'The entry explains the transient RPC condition.',
    'It shows the SDK retry settings.',
    'It says when to change endpoints instead of retrying.',
  ],
);
i(
  'ci: run cargo tests with --locked',
  'ci',
  'chore',
  'GitHub Actions, Cargo',
  'A workflow can silently update `Cargo.lock` and test a different dependency set.',
  [
    'Every cargo test and clippy command uses `--locked`.',
    'A stale lockfile fails the job instead of being rewritten.',
    'The contracts job still passes on a clean checkout.',
  ],
);
i(
  'ci: build the examples package on every pull request',
  'ci',
  'chore',
  'GitHub Actions, pnpm',
  '`examples/basic-payment` can break without failing CI because it is outside the workspace build.',
  [
    'A CI job installs and typechecks the example.',
    'The job runs on changes under `examples/` and on `main`.',
    'The job name is added to the branch protection list.',
  ],
);

export const EXTENDED_ISSUES = entries;
