# @edge-protocol/sdk — Full Developer Reference

> Delegated spending authorization for AI agents on Sui. Give agents your rules, not your keys.
>
> v2 passes exist on **testnet** only. Authorization does not move funds. This reference describes the release after 2.0.0; see the [changelog](CHANGELOG.md) for differences.

```bash
pnpm add @edge-protocol/sdk
```

---

## Table of Contents

- [v1 → v2 Migration Notes](#v1--v2-migration-notes)
- [Core Concepts](#core-concepts)
- [Signer requirements](#signer-requirements)
- [Approving an escalated payment](#approving-an-escalated-payment)
- [Settlement and integration helpers](#settlement-and-integration-helpers)
- [Installation](#installation)
- [EdgePass API](#edgepass-api)
- [Simulation](#simulation)
- [Budget Intelligence](#budget-intelligence)
- [withPolicy](#withpolicy)
- [React Hooks](#react-hooks)
- [Templates](#templates)
- [Events System](#events-system)
- [PolicyEngine](#policyengine)
- [Types](#types)
- [Constants](#constants)
- [Integration Examples](#integration-examples)
- [Error Handling](#error-handling)
- [Architecture](#architecture)
- [Move Contract](#move-contract)
- [Security Model](#security-model)
- [Testing](#testing)

---

## v1 → v2 Migration Notes

There is no v1 creation path anymore — `sdk.create()` only ever mints v2 passes. v1 passes you already hold remain fetchable, inspectable, and revocable. If you're porting an existing v1 integration, these are the traps, roughly in order of how likely they are to bite silently:

1. **`autoThreshold` → `escalateAbove` is a naming inversion, not a rename.** In v1, `escalateThreshold` was the field that actually drove escalation — `autoThreshold` existed on the type but was dead, never read by `PolicyEngine.validate()`. In v2, `escalateThreshold` is gone and **`escalateAbove` is the live field**. If you port a v1 config by mechanically keeping the field named `autoThreshold`, you get no compile error (the old name no longer exists on `EdgePassConfig`, so TypeScript *will* catch a literal object), but if your v1 value ever flows through an `any`-typed boundary, a spread from a saved config, or JS glue code, it can silently land on nothing (or on a genuinely different field) with no error. `sdk.create()` now throws explicitly if a config carries a stray `escalateThreshold` or `autoThreshold` key, specifically to catch this. The correct mapping: **v1's `escalateThreshold` → v2's `escalateAbove`.** v1's `autoThreshold` has no v2 equivalent — there's nothing to carry over from it.

2. **`maxPerTransaction` is now required and hard-enforced on chain — it used to be optional and advisory.** In v1 it was `bigint | undefined`, checked (if present) by the same off-chain `PolicyEngine` that also decided escalation. In v2 it's required, and the Move contract itself asserts `amount <= max_per_transaction` (`EExceedsMaxPerTransaction`) — an amount above it is `blocked`, never `escalated`, and this can't be bypassed by a compromised SDK. If you're porting a v1 config that never set `maxPerTransaction`, decide the ceiling deliberately — don't default it to something that turns previously-escalating amounts into silent blocks. (`sdk.create()` will reject `escalateAbove > maxPerTransaction` for exactly this reason — nothing would ever be able to escalate.)

3. **`EdgePassObject` is flattened — no more nested `.config`.** v1's `pass.config.budget` is now just `pass.budget` on `EdgePassObjectV2`. A mechanical find-replace of `.config.` → `` across a codebase handles most of this, but watch for spread patterns like `{ ...pass.config, ...overrides }` that assumed the nesting.

4. **`sdk.validate()` and `sdk.execute()` now require `EdgePassObjectV2` specifically**, not the `EdgePassObject` union. `sdk.fetch()` can still return either version, so narrow with `isV2(pass)` before calling them — v1 passes are read-only (fetch/inspect/revoke only) and always were, but this is now enforced by the type system instead of just documentation.

5. **`issuer` is bookkeeping only — it is never sent as a transaction argument.** The real on-chain issuer is always `create_pass`'s sender (`ctx.sender()`). If you pass `issuer: someOtherAddress` expecting the contract to record that address as the issuer, it won't — the SDK keeps it around for templates/display, but the sender that signs `create_pass` is authoritative. `agent` is a real argument and is enforced (`ENotAgent` on every `execute_transaction`).

6. **`approvedMerchants` moved from display names to addresses.** v1 allowed `'Shuttle Express'` as a mechanism (the object comparison is a string in the string). v2's Move contract stores `vector<address>` — a string that isn't a valid Sui address will never match, so a v1 allowlist of human-readable names needs a real address for each entry. Use the new `TransactionRequest.merchantLabel` field for display strings instead.

7. **`velocityCap`/`velocityWindowMs` are new required fields with no v1 equivalent.** Set `velocityCap: 0` for "unlimited, same as v1's un-rate-limited behavior" — `velocityWindowMs` can then be anything (the contract and SDK both skip the window check entirely when the cap is 0).

If you're the one deciding how to migrate an app rather than just the SDK: **the semantics you actually want for v1's "auto-approve under $X, escalate above $Y" model are usually `escalateAbove = Y` plus a `maxPerTransaction` you set deliberately** (not derived from the old config, since v1 never had one) — not `escalateAbove = X`. v1's `autoThreshold` (`X`) was UI-only and was never the enforcement boundary.

---

## Core Concepts

### EdgePass

An EdgePass is a Sui Move object that holds a spending policy and its usage counters. As of v2 it's a **shared** object, not an owned one — rights are expressed through an `issuer` (grants and revokes, cannot spend) and an `agent` (spends, cannot revoke or change anything) rather than through object ownership. v1 passes are still fetchable, inspectable, and revocable but cannot be created anymore.

```
budget: $500  ·  max/tx: $200  ·  escalate: >$150  ·  velocity: 20/hr  ·  merchants: [...]  ·  expiry: 48h
```

### Transaction Outcomes

Every `sdk.execute()` returns one of four outcomes:

```
✅ approved   — executed on-chain, digest available
⚠️  escalated  — exceeds threshold, needs user approval
🚫 blocked    — policy rejected, reason provided
❌ error      — not authorized, or the result is unknown; check `code`
```

> **Escalation is notify-only in 2.0.0.** `escalated` is a terminal outcome — `execute()` returns it and stops; nothing is submitted to chain, and there is currently no way to actually execute the transaction after a human approves it. Calling `execute()` again with the same request just returns `escalated` a second time (the check is purely `amount > escalateAbove`, with no notion anywhere of "already approved"). There is deliberately no "approved" flag the caller can set. See [Approving an escalated payment](#approving-an-escalated-payment).

### MIST

All amounts are in MIST — Sui's base unit. The contract stores plain `u64` counters and never handles coins, so MIST is the SDK's convention: nothing converts to or from dollars or any token. Amounts must be positive `bigint` values that fit a `u64`. Never compute them with floating point.

```typescript
// 1 SUI = 1_000_000_000 MIST
import { MIST_PER_SUI } from '@edge-protocol/sdk';
const budget = 500n * MIST_PER_SUI; // 500 SUI
```

---

## Signer requirements

`create()`, `execute()` and `revoke()` take `{ signAndExecute(tx) }`. The signer resolves gas, signs and submits. It **must**:

1. Throw if execution fails, with `digest` on the error if the transaction reached the chain.
2. Resolve with `{ digest }` only after successful execution (`create()` also needs `objectId`).

A wallet API that resolves for failed transactions must be wrapped. The SDK rejects the obvious violations (a failed result object, a missing digest), but it cannot detect a signer that returns a digest for a failed transaction. A complete example is in the [README](README.md#1-provide-a-signer).

---

## Approving an escalated payment

`escalateAbove` is checked only by the SDK. To make review binding, set `maxPerTransaction = escalateAbove` on the agent's standing pass, then have the **issuer** grant a single-use pass for an approved payment:

```typescript
const approval = await sdk.create({
  agent,
  budget: amount,
  maxPerTransaction: amount,
  escalateAbove: amount,
  velocityCap: 1,                       // one action
  velocityWindowMs: 2 * tenMinutes,     // longer than the pass lives
  approvedMerchants: [merchant],
  expiryMs: tenMinutes,
}, issuerSigner);
```

This is enforced on chain with the existing contract: only the issuer can create it, it pays one merchant once for at most `amount`, it expires, and it can be revoked. Limits to know:

- It is bound to merchant and maximum amount, not to your payment intent ID. Record `approval.id` against the intent.
- It is separate from the standing pass: its spend does not reduce that budget, and revoking one does not revoke the other.
- `maxPerTransaction` above the review threshold on the standing pass lets an agent skip review by calling the contract directly.

A first-class approval object needs a contract change; see the [roadmap](../../docs/ROADMAP.md).

---

## Settlement and integration helpers

### `createWithFireblocks(pass, signer, sdk, options)`

Looks up where the payment goes, optionally screens it, authorizes on Sui, then calls your `settle` callback. Despite the name it bundles no provider SDK.

```typescript
const pay = createWithFireblocks(pass, signer, sdk, {
  idempotencyKey: `invoice_${invoiceId}`,   // one key per payment
  // Required. Read from data the agent cannot write; undefined refuses the payment.
  resolveSettlement: async (merchant, amount) => payees.find(merchant, amount),
  // => { destinationAddress, amountUSD } | undefined
  settle: async ({ destinationAddress, amountUSD, intent, edgeDigest }) =>
    provider.pay({ to: destinationAddress, value: amountUSD, externalId: intent.idempotencyKey, note: edgeDigest }),
});
const result = await pay({ merchant, amount });   // the agent supplies nothing else
```

`settle` receives `destinationAddress` and `amountUSD` only from `resolveSettlement`. The SDK does not check that your table is correct.

| Situation | Behaviour |
|---|---|
| Request carries `destinationAddress` or `amountUSD` | `error` / `UNTRUSTED_SETTLEMENT_FIELDS`; nothing is signed |
| Lookup returns nothing, an incomplete entry, or throws | `error` / `NO_SETTLEMENT_TERMS`; nothing is signed |
| Lookup answer changed for a recorded key | `error` / `SETTLEMENT_TERMS_CHANGED`; not resumed |
| Retry after `settle` threw | Reuses the authorization; budget is not consumed again. `settle` runs again, so **the provider must deduplicate**: a timeout does not mean the payment failed |
| Same key, different payment or pass | `error` / `IDEMPOTENCY_KEY_REUSE` |
| Same key while in progress (same process) | `error` / `INTENT_IN_FLIGHT` |
| Authorization result unknown | Key is held; later calls return `RECONCILIATION_REQUIRED` until you check the chain and call `registry.clear(key)` |
| Pass snapshot inactive or expired on retry | `blocked`; pass a freshly fetched pass, since a stale snapshot hides revocation |
| Compliance block or review | Screened before authorization, so nothing is signed or debited. A retry is screened again; if refused then, the earlier debit stays |

What it cannot do: there is no distributed atomicity between Sui and a provider, the registry is in memory (lost on restart, not shared between workers), and it does not track late provider events. The default registry is shared process-wide, so keys must be unique across passes.

#### What this does not protect against on chain

- **Destination and settlement value are not on chain.** The contract checks the merchant address and a `u64` amount. Nothing on chain relates them to `destinationAddress` or `amountUSD`.
- **The agent key can bypass the wrapper.** Whoever holds it can call `execute_transaction` directly: any amount up to `maxPerTransaction`, to any approved merchant, within budget and velocity, with no lookup, screening, idempotency or escalation.
- **Screening is not enforced or recorded on chain.**
- **A shared process is not a boundary.** An agent that can write the lookup's data, hold the provider credentials or run code in the application process can redirect a payment or call the provider itself.
- **No coins move.** Edge records an authorization; settlement happens elsewhere and can differ from it.

The static `EdgePass.withFireblocks()` is deprecated: it still takes `destinationAddress` and `amountUSD` from the request, screens nothing and has no idempotency.

### `ComplianceEngine`

Takes the highest signal score: block at `blockThreshold` (70), review at `escalateThreshold` (30). The blocklist wins over the allowlist. A provider that fails forces review. With no providers, every address not blocklisted passes. `sanctionsEnabled` and `amlEnabled` are accepted but unused. `createFireblocksComplianceProvider` and `createChainalysisProvider` wrap a screening function you write.

### `parseDynamicJWT` and `DynamicIdentityEngine`

```typescript
const identity = await parseDynamicJWT(token, async (_payload, rawToken) => verifyAgainstJWKS(rawToken));
```

Without `verifyFn` the signature is not checked and the token can be forged. `bind()` attaches identity fields to a local copy of the pass; nothing is written on chain, so it is an application-level check, not protection for the pass itself.

### `WalrusAudit`

```typescript
const audit = new WalrusAudit('testnet');
const { blobId } = await audit.write(entries, pass.id, fundedKeypair);
const stored = await audit.read(blobId);
```

Nothing calls this automatically. Blobs are public, expire after the storage epochs you pay for (default 5), and are not proof that the entries are true. Verify against chain events, and keep sensitive data out.

---

## Installation

```bash
npm install @edge-protocol/sdk
pnpm add @edge-protocol/sdk
yarn add @edge-protocol/sdk
```

React hook requires React 18+:
```typescript
import { useEdgePass } from '@edge-protocol/sdk/react';
```

---

## EdgePass API

### `new EdgePass(config)`

```typescript
import { EdgePass } from '@edge-protocol/sdk';

const sdk = new EdgePass({
  network: 'testnet',       // 'mainnet' | 'testnet' | 'devnet'
  onChainDenials: false,    // default; see execute() below
});
```

`enokiApiKey` is optional; the SDK does not read it.

---

### `sdk.create(config, signer)` → `Promise<EdgePassObjectV2>`

Mint a new EdgePass as a shared Move object on Sui. There is no v1 creation path anymore — every pass `create()` mints is v2.

```typescript
const pass = await sdk.create({
  agent:              agentAddress,        // spends — cannot revoke or reconfigure
  issuer:             userAddress,         // optional; SDK-side bookkeeping only —
                                            // the real on-chain issuer is always the tx sender
  budget:             500n * MIST_PER_SUI,
  escalateAbove:      150n * MIST_PER_SUI, // off-chain routing to a human — NOT enforced on chain
  maxPerTransaction:  300n * MIST_PER_SUI, // hard ceiling — enforced on chain, required
  velocityCap:        20,                  // max actions per window, 0 = unlimited
  velocityWindowMs:   60 * 60 * 1000,      // required (>0) whenever velocityCap > 0
  approvedMerchants:  ['0xshuttle...', '0xhydrabar...', '0xfestivalkitchen...'], // addresses, not names
  expiryMs:           48 * 60 * 60 * 1000,
}, signer);

console.log(pass.id);        // Sui object ID
console.log(pass.expiresAt); // Unix timestamp
```

**Constraints** (mirrored client-side in `create()`; the contract enforces its own subset via `EInvalidConfig`):
`escalateAbove ≤ maxPerTransaction ≤ budget`, `maxPerTransaction > 0`, `velocityWindowMs > 0` whenever `velocityCap > 0`, `approvedMerchants` non-empty, `expiryMs > 0`.

**Parameters:**

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `agent` | `string` | ✅ | Sui address that spends against the pass. Cannot revoke, cannot reconfigure. |
| `issuer` | `string` | ❌ | SDK-side bookkeeping (templates, display) only — **never sent as a transaction argument**. On chain the issuer is always the sender of `create_pass`. |
| `budget` | `bigint` | ✅ | Total spend limit in MIST |
| `escalateAbove` | `bigint` | ✅ | Off-chain escalation routing threshold. **Not enforced on chain.** Named `autoThreshold` before this field's semantics were clarified — see [Migration Notes](#v1--v2-migration-notes). |
| `maxPerTransaction` | `bigint` | ✅ | Hard per-transaction ceiling. Enforced on chain — amounts above this are `blocked`, not escalated. |
| `velocityCap` | `number` | ✅ | Max actions per window. `0` means unlimited. |
| `velocityWindowMs` | `number` | ✅ | Window length in ms. Required (`> 0`) whenever `velocityCap > 0`. |
| `approvedMerchants` | `string[]` | ✅ | Allowlist of settlement destinations, as **addresses** — not display names |
| `expiryMs` | `number` | ✅ | Duration until expiry in ms |

---

### `EdgePass.fromTemplate(template, overrides)` → `EdgePassConfig`

```typescript
const config = EdgePass.fromTemplate('festival', {
  approvedMerchants: ['0xshuttle...', '0xhydrabar...'],
  agent: agentAddress,
});
const pass = await sdk.create(config, signer);
```

---

### `sdk.execute(pass, request, signer)` → `Promise<TransactionOutcome>`

Execute a transaction against an EdgePass. Requires `EdgePassObjectV2` — v1 passes are read-only, so narrow with `isV2()` first if `pass` came from `sdk.fetch()`. Blocked and escalated decisions are made locally and nothing is submitted.

`onChainDenials: true` is a **diagnostic mode**: a locally blocked call is submitted anyway so the Move abort is recorded. It is a real transaction. If chain state differs from the local check (for example, clock skew) it can succeed and consume budget, reported as `error` / `UNEXPECTED_EXECUTION`. Invalid amounts are never submitted.

```typescript
const outcome = await sdk.execute(pass, {
  merchant: '0xshuttle...',
  amount:   45n * MIST_PER_SUI,
}, signer);

switch (outcome.status) {
  case 'approved':
    console.log('tx digest:', outcome.digest);
    break;
  case 'escalated':
    await sendPushNotification(outcome.reason);
    break;
  case 'blocked':
    console.log('blocked:', outcome.reason, outcome.digest, outcome.abortCode);
    break;
  case 'error':
    console.error('infrastructure failure:', outcome.reason);
    break;
}
```

---

### `sdk.validate(pass, request)` → `PolicyValidation`

Preview a single transaction outcome. Zero network calls. Sub-millisecond. Also requires `EdgePassObjectV2`.

```typescript
const preview = sdk.validate(pass, { merchant, amount });
if (!preview.allowed)           return showBlockedUI(preview.reason);
if (preview.requiresEscalation) return showEscalationUI(preview.reason);
const outcome = await sdk.execute(pass, request, signer);
```

---

### `sdk.fetch(objectId)` → `Promise<EdgePassObject | null>`

Fetch a live EdgePass from the Sui network — v1 or v2, whichever the object ID points to. Narrow before doing anything version-specific:

```typescript
import { isV2 } from '@edge-protocol/sdk';

const pass = await sdk.fetch('0x4e2f...8b91');
if (!pass) { console.log('not found'); return; }
if (!isV2(pass)) { console.log('v1 pass — read-only, cannot execute/validate'); return; }
const outcome = await sdk.execute(pass, request, signer); // pass is narrowed to EdgePassObjectV2 here
```

---

### `sdk.revoke(pass, signer)` → `Promise<{ digest: string }>`

Revoke an EdgePass on-chain. Works on either version — v1's `revoke_pass` takes no `Clock`, v2's does; the SDK picks the right call for you.

```typescript
const { digest } = await sdk.revoke(pass, signer);
```

---

### `sdk.isValid(pass)` → `boolean`

Returns `true` if the pass is active and not expired.

---

## Simulation

Plan an agent session without executing. Zero network calls. Sub-millisecond.

### `sdk.simulate(pass, requests[])` → `SimulationResult`

```typescript
const plan = sdk.simulate(pass, [
  { merchant: '0xshuttle...',     amount: 45n * MIST_PER_SUI, merchantLabel: 'Shuttle Express' },
  { merchant: '0xfestival...',    amount: 22n * MIST_PER_SUI, merchantLabel: 'Festival Kitchen' },
  { merchant: '0xshadytokens...', amount: 1n,                 merchantLabel: 'ShadyTokens.xyz — not approved' },
  { merchant: '0xstageaccess...', amount: 220n * MIST_PER_SUI, merchantLabel: 'Stage Access VIP' },
]);

console.log(plan.summary);
// { approvedCount: 2, blockedCount: 1, escalatedCount: 1, totalDecisions: 4 }

console.log(plan.utilizationPct);   // projected budget usage after approved decisions
console.log(plan.totalSpend);       // total MIST of approved decisions only
console.log(plan.remainingBudget);  // projected remaining after all approved

// Inspect individual decisions
plan.approved.forEach(d => {
  console.log(d.request.merchant, d.projectedRemaining);
});

// Show plan, then execute
for (const decision of plan.approved) {
  await sdk.execute(pass, decision.request, signer);
}
```

**`SimulationResult`:**

```typescript
interface SimulationResult {
  decisions:       SimulatedDecision[];  // all decisions in order
  approved:        SimulatedDecision[];  // will execute on-chain
  blocked:         SimulatedDecision[];  // rejected by policy
  escalated:       SimulatedDecision[];  // need human approval
  totalSpend:      bigint;               // sum of approved amounts
  remainingBudget: bigint;               // projected remaining
  utilizationPct:  number;               // 0-100
  summary: {
    approvedCount:  number;
    blockedCount:   number;
    escalatedCount: number;
    totalDecisions: number;
  };
}
```

**`SimulatedDecision`:**

```typescript
interface SimulatedDecision {
  request:            TransactionRequest;
  outcome:            'approved' | 'escalated' | 'blocked';
  reason:             string;
  projectedSpent:     bigint;  // pass.spent after this decision
  projectedRemaining: bigint;  // budget remaining after this decision
}
```

---

## Budget Intelligence

### `sdk.velocityStatus(pass)` → `VelocityStatus`

v2 only. Accounts for a window roll that would happen if checked "now" — mirrors the roll-forward-before-testing-rate logic in `execute_transaction`.

```typescript
const velocity = sdk.velocityStatus(pass);
// { cap: 20, used: 6, remaining: 14, windowMs: 3_600_000, windowResetsAt: ..., isExhausted: false, isUnlimited: false }

if (velocity.isExhausted) console.log(`Rate limited until ${new Date(velocity.windowResetsAt)}`);
```

### `sdk.budgetStatus(pass, nearLimitThreshold?)` → `BudgetStatus`

```typescript
const status = sdk.budgetStatus(pass);
// {
//   budget:         500000000000n,
//   spent:          218000000000n,
//   remaining:      282000000000n,
//   utilizationPct: 43.6,
//   isNearLimit:    false,   // true when > 80% (configurable)
//   isExhausted:    false,
// }

if (status.isExhausted) stopAgent();
if (status.isNearLimit) warnUser(`${status.utilizationPct.toFixed(1)}% of budget used`);
```

### `sdk.utilizationPct(pass)` → `number`

Budget utilization as 0-100. Use for progress bars.

### `sdk.isNearLimit(pass, threshold?)` → `boolean`

Returns `true` if utilization exceeds threshold (default 80%).

```typescript
sdk.isNearLimit(pass)       // true if > 80% spent
sdk.isNearLimit(pass, 0.5)  // true if > 50% spent
```

### `sdk.remainingBudget(pass)` → `bigint`

Remaining budget in MIST.

### `sdk.timeRemaining(pass)` → `number`

Milliseconds until expiry. Returns 0 if expired.

### `sdk.isExpiringSoon(pass, withinMs?)` → `boolean`

Returns `true` if pass expires within the given window (default 1 hour).

---

## withPolicy

Wrap any async function with EdgePass policy enforcement. The wrapped function only executes if the transaction is approved.

### `EdgePass.withPolicy(pass, signer, sdk, fn)`

```typescript
const safePurchase = EdgePass.withPolicy(pass, signer, sdk, async (request) => {
  // This only runs if EdgePass approves the transaction
  return await purchaseItem(request.merchant, request.amount);
});

const { outcome, result } = await safePurchase({
  merchant: '0xhydrabar...',
  merchantLabel: 'Hydra Bar',
  amount: 32n * MIST_PER_SUI,
});

// outcome.status === 'approved' | 'blocked' | 'escalated' | 'error'
// result is undefined if blocked/escalated/error
```

Perfect for wrapping Vercel AI SDK tools:

```typescript
import { tool } from 'ai';
import { z } from 'zod';

export const purchaseTool = tool({
  description: 'Purchase within EdgePass policy boundaries',
  parameters: z.object({ merchant: z.string(), mist: z.string().regex(/^[1-9][0-9]{0,19}$/) }),
  execute: async ({ merchant, mist }) => {
    const safePurchase = EdgePass.withPolicy(pass, signer, sdk, async (req) => {
      return await processPayment(req);
    });
    const { outcome } = await safePurchase({ merchant, amount: BigInt(mist) });
    if (outcome.status !== 'approved') return { success: false, reason: outcome.reason };
    return { success: true, digest: outcome.digest };
  }
});
```

---

## React Hooks

```typescript
import { useEdgePass, useBudgetStatus, useSimulate } from '@edge-protocol/sdk/react';
```

### `useEdgePass(config)` → `UseEdgePassResult`

Full-featured hook. Fetches pass on mount, exposes execute/simulate/budgetStatus, refreshes after approved transactions.

```typescript
const {
  pass,         // EdgePassObject | null
  loading,      // boolean
  error,        // Error | null
  execute,      // (request) => Promise<TransactionOutcome>
  simulate,     // (requests[]) => SimulationResult | null
  budgetStatus, // BudgetStatus | null
  refresh,      // () => Promise<void> — manually re-fetch
  sdk,          // EdgePass instance
} = useEdgePass({
  passId:       'YOUR_PASS_ID',
  network:      'testnet',
  enokiApiKey:  'YOUR_KEY',
  signer,                      // optional — needed for execute()
  autoRefresh:  true,          // re-fetch after approved execute (default: true)
  pollInterval: 30_000,        // poll every 30s (default: 0 = disabled)
});
```

### `useBudgetStatus(config)` → `BudgetStatus | null`

Lightweight hook for budget display components.

```typescript
function BudgetBar({ passId }) {
  const status = useBudgetStatus({ passId, network: 'testnet', enokiApiKey: KEY });
  return <progress value={status?.utilizationPct ?? 0} max={100} />;
}
```

### `useSimulate(config, requests[])` → `SimulationResult | null`

Reactive simulation hook. Re-runs whenever requests change.

```typescript
function AgentPlanPreview({ passId, decisions }) {
  const plan = useSimulate({ passId, network: 'testnet', enokiApiKey: KEY }, decisions);
  if (!plan) return null;
  return (
    <div>
      <span>{plan.summary.approvedCount} will execute</span>
      <span>{plan.summary.blockedCount} will be blocked</span>
    </div>
  );
}
```

---

## Templates

Each template also ships a `velocityCap` / `velocityWindowMs` default — see [`constants.ts`](src/utils/constants.ts) for the exact rate limits.

| Template | Budget | Escalate ≥ | Max/tx | Expiry |
|----------|--------|------------|--------|--------|
| `festival` | 300 SUI | 50 SUI | 200 SUI | 48h |
| `gaming` | 50 SUI | 2 SUI | 10 SUI | 4h |
| `subscription` | 200 SUI | 20 SUI | 50 SUI | 30d |
| `defi` | 10,000 SUI | 500 SUI | 2,000 SUI | 7d |
| `enterprise` | 50,000 SUI | 1,000 SUI | 10,000 SUI | 30d |
| `x402` | 1,000 SUI | 10 SUI | 200 SUI | 24h |

---

## Events System

Subscribe to transaction outcomes without polling. Chain-able.

```typescript
sdk
  .on('approved', ({ outcome, pass, request }) => {
    updateBudgetUI(pass);
    auditLog.write(outcome.digest);
  })
  .on('escalated', ({ request }) => {
    slack.notify(`Approve $${request.amount} at ${request.merchant}?`);
  })
  .on('blocked', ({ outcome }) => {
    logger.warn(outcome.reason);
  });

await sdk.execute(pass, request, signer);

// Cleanup
sdk.off('approved', handler);
sdk.removeAllListeners();
```

Events fire for `approved`, `escalated`, `blocked` only. Infrastructure errors (`status: 'error'`) do not fire events — check `outcome.status === 'error'` explicitly.

---

## PolicyEngine

Access the validation engine directly.

```typescript
import { PolicyEngine } from '@edge-protocol/sdk';
```

### `PolicyEngine.validate(pass, request)` → `PolicyValidation`

Requires `EdgePassObjectV2` — this is the v2-only decision engine `sdk.validate()`/`sdk.execute()` delegate to.

**Validation rules (in order — matches the Move contract's assertion order in `execute_transaction`, except escalation, which the contract doesn't know about):**
0. Amount must be a positive `bigint` that fits a `u64`
1. Pass must be active
2. Pass must not be expired
3. Merchant must be in `approvedMerchants`
4. Amount must not exceed `maxPerTransaction` — hard block, not escalation
5. Must be within the velocity window (`velocityCap` / `velocityWindowMs`) — skipped entirely when `velocityCap` is `0`
6. Amount must not exceed remaining budget (`budget - spent`)
7. If amount > `escalateAbove` → escalate (off-chain routing only — the contract doesn't check this)
8. Otherwise → auto-approve

### `PolicyEngine.simulate(pass, requests[])` → `SimulationResult`

Static version of `sdk.simulate()`.

### `PolicyEngine.isValid(pass)` → `boolean`
### `PolicyEngine.remainingBudget(pass)` → `bigint`
### `PolicyEngine.utilizationPct(pass)` → `number`
### `PolicyEngine.isNearLimit(pass, threshold?)` → `boolean`
### `PolicyEngine.budgetStatus(pass, threshold?)` → `BudgetStatus`
### `PolicyEngine.timeRemaining(pass)` → `number`
### `PolicyEngine.isExpiringSoon(pass, withinMs?)` → `boolean`

---

## Types

```typescript
import type {
  EdgePassConfig,
  EdgePassObject,     // = EdgePassObjectV1 | EdgePassObjectV2
  EdgePassObjectV1,
  EdgePassObjectV2,
  TransactionRequest,
  TransactionOutcome,
  PolicyValidation,
  SimulatedDecision,
  SimulationResult,
  BudgetStatus,
  VelocityStatus,
  DenialReason,
  Network,
  EdgeSDKConfig,
} from '@edge-protocol/sdk';
import { isV1, isV2, ABORT_CODES } from '@edge-protocol/sdk';
```

### `EdgePassConfig`

The only version `sdk.create()` accepts — there is no v1 creation path anymore.

```typescript
interface EdgePassConfig {
  agent:             string;   // spends — cannot revoke, cannot change anything
  issuer?:           string;   // SDK-side bookkeeping only — never sent on-chain;
                                // the real issuer is always create_pass's sender
  budget:            bigint;
  escalateAbove:     bigint;   // off-chain escalation routing — NOT enforced on chain
  maxPerTransaction: bigint;   // hard ceiling — enforced on chain
  velocityCap:       number;   // max actions per window; 0 = unlimited
  velocityWindowMs:  number;   // required (>0) whenever velocityCap > 0
  approvedMerchants: string[]; // addresses, not display names
  expiryMs:          number;
}
```

### `EdgePassObject` — discriminated union on `version`

v1 objects are read-only (fetch, inspect, revoke) and keep their original owner-based shape. v2 objects are flattened — no nested `config` — and carry the issuer/agent split and velocity fields.

```typescript
interface EdgePassObjectV1 {
  version:            'v1';
  id:                 string;
  owner:              string;
  budget:             bigint;
  autoThreshold:      bigint;   // dead even in v1 — never enforced, display-only
  escalateThreshold:  bigint;   // the field that actually drove escalation in v1
  maxPerTransaction?: bigint;
  approvedMerchants:  string[];
  spent:              bigint;
  active:             boolean;
  createdAt:          number;
  expiresAt:          number;
}

interface EdgePassObjectV2 {
  version:              'v2';
  id:                   string;
  initialSharedVersion: string;  // fixed at share_object time, cached forever —
                                  // required to build tx.sharedObjectRef() for
                                  // execute()/revoke(); see "Critical Architecture
                                  // Notes" in HANDOFF.md for why tx.object(pass.id)
                                  // isn't safe to use instead
  issuer:             string;   // grants/revokes, may not spend
  agent:              string;   // spends, may not revoke or change anything
  budget:             bigint;
  escalateAbove:      bigint;   // NOT enforced on chain — see EdgePassConfig above
  maxPerTransaction:  bigint;   // enforced on chain
  velocityCap:        number;
  velocityUsed:       number;
  windowMs:           number;
  windowStartMs:      number;
  approvedMerchants:  string[];
  spent:              bigint;
  active:             boolean;
  createdAt:          number;
  expiresAt:          number;
}

type EdgePassObject = EdgePassObjectV1 | EdgePassObjectV2;

function isV1(pass: EdgePassObject): pass is EdgePassObjectV1;
function isV2(pass: EdgePassObject): pass is EdgePassObjectV2;
```

`sdk.validate()` and `sdk.execute()` require `EdgePassObjectV2` specifically — narrow with `isV2()` after `sdk.fetch()`, which can return either version.

### `TransactionRequest`

```typescript
interface TransactionRequest {
  merchant:       string;
  amount:         bigint;
  merchantLabel?: string;                  // display only — not enforced; approvedMerchants are addresses
  metadata?:      Record<string, string>;
}
```

### `TransactionOutcome`

```typescript
type TransactionOutcome =
  | { status: 'approved';  digest: string; objectId?: string; auto: true  }
  | { status: 'escalated'; reason: string;                    auto: false } // terminal — see note below
  | { status: 'blocked';   reason: string; digest?: string; abortCode?: number; auto: false }
  | { status: 'error';     reason: string; code?: string; digest?: string; abortCode?: number; auto: false };
```

`escalated` has no `digest` field by design — it's a terminal state in 2.0.0, not a pending one. There is no resolve-after-approval call that turns an `escalated` outcome into an `approved` one; a resolve path is on the roadmap. See [Transaction Outcomes](#transaction-outcomes) above.

`digest`/`abortCode` on `blocked` are only present when `onChainDenials` is enabled (default `false`) and the denial was actually recorded as an aborted transaction — see [Move Contract](#move-contract) for how `abortCode` maps to `ABORT_CODES`.

### `SimulationResult`

```typescript
interface SimulationResult {
  decisions:       SimulatedDecision[];
  approved:        SimulatedDecision[];
  blocked:         SimulatedDecision[];
  escalated:       SimulatedDecision[];
  totalSpend:      bigint;
  remainingBudget: bigint;
  utilizationPct:  number;
  summary: {
    approvedCount:  number;
    blockedCount:   number;
    escalatedCount: number;
    totalDecisions: number;
  };
}
```

### `SimulatedDecision`

```typescript
interface SimulatedDecision {
  request:            TransactionRequest;
  outcome:            'approved' | 'escalated' | 'blocked';
  reason:             string;
  projectedSpent:     bigint;
  projectedRemaining: bigint;
}
```

### `BudgetStatus`

```typescript
interface BudgetStatus {
  budget:         bigint;
  spent:          bigint;
  remaining:      bigint;
  utilizationPct: number;
  isNearLimit:    boolean;
  isExhausted:    boolean;
}
```

### `PolicyValidation`

```typescript
interface PolicyValidation {
  allowed:            boolean;
  requiresEscalation: boolean;
  reason:             string;
}
```

### `VelocityStatus`

Returned by `sdk.velocityStatus(pass)` / `PolicyEngine.velocityStatus(pass)`. `cap === 0` means unlimited — `isUnlimited` is `true` and the usage fields are meaningless.

```typescript
interface VelocityStatus {
  cap:            number;
  used:           number;
  remaining:      number;
  windowMs:       number;
  windowResetsAt: number;
  isExhausted:    boolean;
  isUnlimited:    boolean;
}
```

### `DenialReason` / `ABORT_CODES`

`abortCode` on a `blocked` `TransactionOutcome` is one of these — must match `navis::edge_pass_v2`'s error constants exactly.

```typescript
const ABORT_CODES = {
  EPassInactive:             1,
  EPassExpired:              2,
  EMerchantNotApproved:      3,
  EBudgetExceeded:           4,
  EVelocityExceeded:         5,
  EExceedsMaxPerTransaction: 6,
  ENotAgent:                 7,
  ENotIssuer:                8,
  EInvalidConfig:            9,
} as const;

type DenialReason = keyof typeof ABORT_CODES;
```

---

## Constants

```typescript
import {
  MIST_PER_SUI,      // 1_000_000_000n
  NETWORK_URLS,      // { mainnet, testnet, devnet }
  EDGE_PACKAGE_ID,   // { mainnet: { v1, v2 }, testnet: { v1, v2 }, devnet: { v1, v2 } }
                     // — an empty string means "not deployed there yet"; e.g.
                     //   mainnet.v2 is '' because v2 is testnet-only for now.
  EDGE_TEMPLATES,    // all 6 templates
  DEFAULT_GAS_BUDGET // 10_000_000n
} from '@edge-protocol/sdk';
```

---

## Integration Examples

Merchant addresses below (`0xshuttle...` etc.) are placeholders — `approvedMerchants` takes real Sui addresses, not display names. Keep human-readable labels off chain; use `TransactionRequest.merchantLabel` for UI display only.

### AI Agent with Claude

```typescript
import { EdgePass, MIST_PER_SUI } from '@edge-protocol/sdk';
import Anthropic from '@anthropic-ai/sdk';

const sdk = new EdgePass({ network: 'testnet' });
const pass = await sdk.create(
  EdgePass.fromTemplate('festival', {
    approvedMerchants: ['0xshuttle...', '0xhydrabar...', '0xstageaccess...'],
    agent: agentAddress,
    issuer: userAddress,
  }),
  signer
);

const claude = new Anthropic();
const response = await claude.messages.create({
  model: 'claude-sonnet-5-6',
  max_tokens: 500,
  messages: [{ role: 'user', content: 'Plan my festival spending. Return a JSON array of { merchant, mist } decisions, mist as an integer string.' }]
});

// Model output is untrusted: validate the shape, resolve merchant names through
// your own directory, and ask for amounts as integer MIST strings.
const block = response.content[0];
if (block.type !== 'text') throw new Error('expected text');
const decisions: { merchant: string; mist: string }[] = JSON.parse(block.text);

// Simulate first — show plan before executing
const plan = sdk.simulate(pass, decisions.map(d => ({
  merchant: merchantDirectory[d.merchant] ?? d.merchant,
  amount: BigInt(d.mist),
})));

console.log(`Plan: ${plan.summary.approvedCount} approved, ${plan.summary.blockedCount} blocked`);

// Execute approved decisions
for (const decision of plan.approved) {
  const outcome = await sdk.execute(pass, decision.request, signer);
  console.log(outcome.status, outcome.digest);
}
```

### DeFi Trading Agent

```typescript
const pass = await sdk.create(
  EdgePass.fromTemplate('defi', {
    approvedMerchants: ['0xdeepbook...', '0xcetus...', '0xturbos...'],
    budget: 5_000n * MIST_PER_SUI,
    agent: agentAddress,
    issuer: userAddress,
  }),
  signer
);

async function executeTrade(dex: string, amount: bigint) {
  const preview = sdk.validate(pass, { merchant: dex, amount });
  if (!preview.allowed) { logger.warn(`blocked: ${preview.reason}`); return; }
  if (preview.requiresEscalation) { await riskTeam.requestApproval({ dex, amount }); return; }
  const outcome = await sdk.execute(pass, { merchant: dex, amount }, signer);
  logger.info(`Trade executed: ${outcome.digest}`);
}
```

### Enterprise Treasury Agent

```typescript
const pass = await sdk.create(
  EdgePass.fromTemplate('enterprise', {
    approvedMerchants: ['0xvendora...', '0xvendorb...'],
    budget:            100_000n * MIST_PER_SUI,
    escalateAbove:      10_000n * MIST_PER_SUI,
    maxPerTransaction:  25_000n * MIST_PER_SUI,
    agent:              treasuryBotAddress,
    issuer:             cfoAddress,
  }),
  signer
);

for (const payment of scheduledPayments) {
  const outcome = await sdk.execute(pass, { merchant: payment.vendor, amount: payment.amount }, signer);
  if (outcome.status === 'escalated') await cfo.requestApproval(payment);
}
```

---

## Error Handling

```typescript
const outcome = await sdk.execute(pass, request, signer);

switch (outcome.status) {
  case 'approved':   // outcome.digest is the Sui tx hash
  case 'escalated':  // outcome.reason explains why
  case 'blocked':    // outcome.reason explains why
  case 'error':      // check outcome.code (and outcome.digest) before retrying
}
```

### Error codes

`EDGE_ERROR_CODES` is exported.

| Code | Meaning | Retry |
|---|---|---|
| `NOT_SUBMITTED` | Failed before signing or in pre-flight simulation | Yes |
| `EXECUTION_FAILED` | Aborted on chain; `digest` and `abortCode` set | Yes; no budget consumed |
| `UNKNOWN_STATUS` | Signer failed without clear evidence | Check the chain first |
| `NETWORK_FAILURE`, `SIGNING_FAILURE`, `OBJECT_NOT_FOUND`, `UNKNOWN` | Classified from the error text; submission status unknown | Check the chain first |
| `UNEXPECTED_EXECUTION` | Diagnostic call succeeded and consumed budget | No |

`revoke()` throws if the signer reports failure. After revoking, `fetch()` the pass and confirm `active` is `false`. `create()` can throw after the transaction succeeded (for example, if the follow-up read fails), so check for the new pass before creating another.

### Events

Events fire for `approved`, `escalated` and `blocked`. Errors do not emit; handle the returned outcome. Listener errors, including rejected promises, are logged and do not change the outcome. To correlate, put your ID in `request.metadata`; it is delivered with the event and is not sent on chain.

### Common blocked reasons

| Reason | Cause | `abortCode` (`ABORT_CODES`) |
|--------|-------|------|
| `EdgePass is inactive` | Pass was revoked | `EPassInactive` (1) |
| `EdgePass has expired` | `expiresAt` passed | `EPassExpired` (2) |
| `Merchant "X" is not approved` | Not in allowlist | `EMerchantNotApproved` (3) |
| `Amount must be a positive bigint that fits a u64` | Zero, negative, non-bigint or too large | — (local only) |
| `Amount exceeds per-transaction limit of N MIST` | Amount > `maxPerTransaction` | `EExceedsMaxPerTransaction` (6) |
| `Velocity cap of N actions per Nms window exceeded` | Rate limit hit | `EVelocityExceeded` (5) |
| `Insufficient budget. Remaining: N MIST` | Remaining < amount | `EBudgetExceeded` (4) |

`Amount exceeds auto threshold` is **not** in this table — that's `requiresEscalation: true` from `sdk.validate()`, not a block. Escalation is off-chain routing; the contract has no assertion for it and never aborts because of it. The `abortCode` column only applies when `onChainDenials` is enabled and the denial actually reached the chain — see [`TransactionOutcome`](#transactionoutcome).

---

## Architecture

```
Issuer ── create_pass ──▶ EdgePass (shared object)
Agent  ── sdk.execute() ─▶ PolicyEngine (local preview: blocked / escalated stop here)
                              └─▶ execute_transaction (Move re-checks, updates counters, emits event)
Your application ──▶ settlement, audit storage, reconciliation (separate systems)
```

The Move call is atomic. Settlement and audit writes are not part of it.

The pass is **shared**, not owned, so an issuer and a different agent key can both reference it; rights come from sender checks. The module has `remove_merchant` and no `add_merchant`, and no function raises a limit. This holds for the published code: see the upgrade note below.

---

## Move Contract

| Module | Network | Package |
|---|---|---|
| `navis::edge_pass_v2` | testnet | `0xe781abc2d83f5400a2863501a40e0ed9c68f5af63c62f050c564bacaf495361a` |
| `navis::edge_pass` (v1) | mainnet | `0x2ad62ac22e74172cc2e33cbebd7471fb16403831b3bdd1143d51935cefd1bbde` |
| `navis::edge_pass` (v1) | testnet | `0x9f4065009494aa5acd92a5c72a6c22ce80939b2bddae3b34345459bc98d2501d` |

`fetch()` rejects objects whose type is not from the configured package.

**Upgradeability.** The testnet v2 `UpgradeCap` has the `compatible` policy. Its holder can publish new module versions that operate on existing passes, including new functions that change limits.

**Velocity is a fixed window**, not a sliding one. A new window starts at the first action after the previous one elapsed, so up to twice the cap can execute close together across a boundary.

### Contract functions

Field names on chain are the Move struct's own — note `auto_threshold` is still the on-chain name for what the SDK exposes as `escalateAbove` (`ExecutionEngine.fetchPass()` does that mapping for you; you only see the raw name if you read the object directly via a Sui explorer or RPC call).

```move
public fun create_pass(
  agent: address, budget: u64, auto_threshold: u64, max_per_transaction: u64,
  velocity_cap: u64, window_ms: u64, approved_merchants: vector<address>,
  expiry_ms: u64, clock: &Clock, ctx: &mut TxContext,
)
// issuer = ctx.sender() — never passed as an argument

public fun execute_transaction(
  pass: &mut EdgePassV2, amount: u64, merchant: address,
  clock: &Clock, ctx: &TxContext,
)
// aborts unless ctx.sender() == pass.agent

public fun revoke_pass(pass: &mut EdgePassV2, clock: &Clock, ctx: &TxContext)
// aborts unless ctx.sender() == pass.issuer — deactivates, does not destroy;
// the object persists as an audit record and every subsequent check fails

public fun remove_merchant(pass: &mut EdgePassV2, merchant: address, ctx: &TxContext)
// issuer-only. There is deliberately no add_merchant — scope can only narrow.
```

v1's `navis::edge_pass::revoke_pass(pass: &mut EdgePass, ctx: &mut TxContext)` still exists on chain (no `Clock` argument) — `sdk.revoke()` picks the right one for you based on `pass.version`.

### On-chain enforcement

Up to seven assertions run inside the Move VM on every `execute_transaction`, in this order:

```move
assert!(pass.active, EPassInactive);
assert!(now <= pass.expires_at_ms, EPassExpired);
assert!(ctx.sender() == pass.agent, ENotAgent);
assert!(pass.approved_merchants.contains(&merchant), EMerchantNotApproved);
assert!(amount <= pass.max_per_transaction, EExceedsMaxPerTransaction);
assert!(pass.velocity_used + 1 <= pass.velocity_cap, EVelocityExceeded); // skipped when velocity_cap == 0
assert!(pass.spent + amount <= pass.budget, EBudgetExceeded);
```

Plus `EInvalidConfig` checks in `create_pass` (budget/max/merchants/expiry/velocity sanity) and `ENotIssuer` in `revoke_pass`/`remove_merchant`. `escalateAbove`/`auto_threshold` is not in this list on purpose — escalation is a routing decision the SDK makes, not something the contract can refuse. An agent cannot bypass these through the published module. The contract does not check that `merchant` received anything: it is an address compared against the allowlist.

---

## Security Model

### Layer 1 — TypeScript PolicyEngine

Fast, zero network calls, under 1ms. Can be bypassed by a compromised agent runtime. Treat as a UX convenience — not a security boundary.

### Layer 2 — Sui Move Contract

Enforced by the Sui VM for every caller, subject to the upgrade authority above.

### Production guidelines

- Use separate issuer and agent keys
- Set `maxPerTransaction` to what the agent may spend without review
- Fetch fresh state before decisions that matter
- Bind each approval to one payment intent and deduplicate at the provider
- Keep ephemeral zkLogin keys out of persistent browser storage
- Use a dedicated RPC provider; the default public fullnodes are rate limited
- Treat the contracts and SDK as unaudited

### Shipped in EdgePassV2

The previous version of this doc listed these as future work — they're implemented now:

- ✅ Velocity windows — `velocityCap` / `velocityWindowMs`, enforced on chain (`EVelocityExceeded`)
- ✅ Merchant address verification — `approvedMerchants` is `address[]`, not `String[]`
- ✅ Rate limiting to prevent rapid budget drain — same velocity mechanism above
- ✅ Issuer/agent separation — when the two addresses differ, a compromised agent key can spend within limits but not revoke; a leaked issuer key can revoke or narrow, not spend this pass
- ⬜ On-chain policy signatures — still not implemented

---

## Testing

```bash
pnpm test           # offline policy and regression tests, mocked signers
pnpm test:package   # build, then import through ESM and CommonJS
```

Move tests: `cd contracts/navis && sui move test`. `src/e2e.testnet.ts` submits real testnet transactions and runs only by hand.

### Testnet run recorded for 2.0.0

One approval and three on-chain denials against the v2 testnet package. Public fullnodes may no longer serve transactions this old.

| Outcome | Digest |
|---|---|
| approved | [`HF7H6Zk…`](https://suiscan.xyz/testnet/tx/HF7H6ZkSRNmtkXwmDpfcw6ceFcL578JrbuXsbdPzvxJm) |
| `EMerchantNotApproved` | [`EizwuS2…`](https://suiscan.xyz/testnet/tx/EizwuS2NxxTXXhtW5F9c78Tw3N8hJFLT9NEVQf466PRr) |
| `EExceedsMaxPerTransaction` | [`3wVfRdQ…`](https://suiscan.xyz/testnet/tx/3wVfRdQbKFEqbeQmaPXpF5wkGG9K1CqkMJbE6762XFYp) |
| `EBudgetExceeded` | [`ER9Kwrj…`](https://suiscan.xyz/testnet/tx/ER9Kwrj5WPh2CKyPXpyvG2b7DLD9PKvfNLpXDX3Mq5TH) |

---

MIT License · [npm](https://npmjs.com/package/@edge-protocol/sdk) · [GitHub](https://github.com/fluturecode/edge) · [Web demo](https://edge-web-cyan.vercel.app)
