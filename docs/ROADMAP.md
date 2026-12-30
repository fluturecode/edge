# Edge roadmap

Proposals, not commitments. Nothing here is implemented.

## Priorities

| # | Item | Where | Needs a design decision |
|---|---|---|---|
| 1 | Release the fixes on this branch | SDK | Version number |
| 2 | Decide upgrade authority: multisig, timelock, or make the package immutable | Contract ops | Yes, before mainnet |
| 3 | Stop sending the demo's ephemeral key to its server | Web app | No |
| 4 | Pluggable intent store and reconciliation | SDK / Edge Payments | Yes |
| 5 | On-chain approval | Contract | Yes |
| 6 | JSON-safe outcomes, `error` events, `removeMerchant()` wrapper | SDK | Small |
| 7 | Move provider helpers to optional packages | SDK (major) | Yes |
| 8 | External audit, then mainnet v2 | Contract | |

## Human approval

Today: a [single-use pass](../packages/sdk/DOCS.md#approving-an-escalated-payment) granted by the issuer.

Proposed: a new module version with an `Approval` object.

| Requirement | Mechanism |
|---|---|
| Request identity | Approval stores a hash of the payment intent |
| Authorized approver | Only `pass.issuer` (or a named approver set at creation, never the agent) can create it |
| Bound to the intent | Stores pass ID, merchant, exact amount and intent hash; execution must match all |
| Expiry | Checked against `Clock` |
| Single use | Consumed by value on execution |
| Revocation | Issuer can delete it; revoking the pass voids it |
| Audit | Events for created, consumed and revoked |
| Revalidation | Execution re-runs every pass check |

To be meaningful the contract must also enforce the threshold, refusing amounts above it without an approval. That changes `execute_transaction` semantics, so it needs a new pass type rather than an upgrade of existing passes. No boolean override, in any layer.

## Persistent idempotency

The current registry is synchronous and in memory, and a database cannot be put behind it. Proposed:

```ts
interface IntentStore {
  /** Atomic insert-if-absent; the basis for cross-worker safety. */
  claim(key: string, fingerprint: string, leaseMs: number): Promise<ClaimResult>;
  transition(key: string, from: Phase, to: Phase, patch: Partial<Intent>): Promise<boolean>;
  listUnresolved(): Promise<Intent[]>;
}
```

Required with it: record the transaction digest before submitting (build and sign first), so a crash leaves something to look up; an `UNKNOWN` settlement phase; lease expiry for dead workers; a reconciliation job that reads chain and provider status; deduplication of late provider events. Keep an in-memory implementation for development.

## Authorization and settlement

Guaranteed: the policy check and counter update are atomic on Sui.

Not guaranteed: that a payment happens, happens once, or matches the authorization. There is no atomicity with an external provider and no refund of on-chain budget. Failed, rejected or compliance-blocked settlements should be ledger entries in Edge Payments, with budget adjusted only by issuing a new pass. Screening before authorizing, where possible, avoids consuming budget for payments that will be refused.

## Multiple assets and fiat

The contract's `u64` has no currency. Money representation (integer minor units plus asset and decimals: SUI 9, USDC and USDT 6 on most chains, USD 2), FX rates and fiat intents belong in Edge Payments. The protocol needs only to record which unit a pass counts, which requires a new pass type, for example `EdgePass<T>`. Do not reinterpret existing MIST-denominated passes.

## Agent interoperability (MCP, n8n, LLM runtimes)

Minimum SDK work, with no new dependencies: a JSON form of passes, requests and outcomes with amounts as decimal strings; stable error codes (added for `error`, still needed for `blocked`); and an intent or correlation ID carried through outcomes. Servers and nodes belong in separate packages. Expose preview and execute to agents; never expose create, revoke or approve.

## Observability

Available: outcome objects, three events, on-chain `TransactionExecuted`, `PassRevoked` and `MerchantRemoved`. Missing: `error` events, machine-readable denial codes for local blocks, correlation IDs and tracing hooks. Add an `onDecision` hook before adopting a tracing library.
