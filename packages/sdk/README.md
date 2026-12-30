# @edge-protocol/sdk

**Delegated spending authorization for AI agents, enforced on Sui.** Give agents your rules, not your keys.

An issuer grants an agent an **EdgePass**: a budget, a per-transaction limit, an action rate, a merchant allowlist and an expiry. The Sui Move contract enforces those limits, and the issuer can revoke the pass.

[API reference](https://github.com/fluturecode/edge/blob/main/packages/sdk/DOCS.md) · [GitHub](https://github.com/fluturecode/edge) · [Move source](https://github.com/fluturecode/edge/blob/main/contracts/navis/sources/edge_pass_v2.move) · [Changelog](CHANGELOG.md)

> **Authorization is not settlement.** An approved request updates counters on the pass and emits an event. No coins or fiat move. Your application settles, verifies and reconciles the payment.

## Network availability

| | Mainnet | Testnet | Devnet |
|---|---|---|---|
| Create and spend against v2 passes | Not deployed | Yes | Not deployed |
| Fetch, inspect and revoke v1 passes | Yes | Yes | Not deployed |

## Install

```bash
npm install @edge-protocol/sdk
```

Requires Node.js 22.12 or later (`@mysten/sui` is ESM-only). Works from ES modules and CommonJS. The React hooks at `@edge-protocol/sdk/react` need React 18 or later.

> **On 2.0.0?** Only `require()` works, and `onChainDenials` defaults to `true`, which submits rejected requests to the chain. Set `onChainDenials: false`. Both are fixed in the next release; see the changelog.

## Try it locally (no keys, no network)

Save as `preview.mjs` and run `node preview.mjs`. It uses a hand-built pass and never signs anything.

```js
import { PolicyEngine, MIST_PER_SUI } from '@edge-protocol/sdk';

const now = Date.now();
const merchant = '0x' + '1'.repeat(64);
const pass = {
  version: 'v2', id: '0x10', initialSharedVersion: '1',
  issuer: '0x20', agent: '0x30', active: true,
  createdAt: now, expiresAt: now + 3_600_000,
  approvedMerchants: [merchant],
  budget: 10n * MIST_PER_SUI, spent: 0n,
  escalateAbove: MIST_PER_SUI, maxPerTransaction: 3n * MIST_PER_SUI,
  velocityCap: 5, velocityUsed: 0, windowMs: 60_000, windowStartMs: now,
};

const requests = [MIST_PER_SUI / 2n, 2n * MIST_PER_SUI, 4n * MIST_PER_SUI]
  .map(amount => ({ merchant, amount }));

const plan = PolicyEngine.simulate(pass, requests);
console.log(plan.decisions.map(d => d.outcome)); // [ 'approved', 'escalated', 'blocked' ]
```

Simulation reads a snapshot and reserves nothing. For one request, check both `allowed` and `requiresEscalation` from `PolicyEngine.validate()`.

## Authorize on testnet

You need two funded testnet keys: an **issuer** and an **agent**. Keep them separate; if they are the same address, the agent can revoke and re-grant its own authority.

### 1. Provide a signer

The SDK builds transactions and your signer submits them. A signer **must throw when execution fails** (attach `digest` if there is one) and resolve with a digest only on success.

```ts
import { EdgePass, MIST_PER_SUI, isV2 } from '@edge-protocol/sdk';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import type { Signer } from '@mysten/sui/cryptography';
import type { Transaction } from '@mysten/sui/transactions';

const client = new SuiGrpcClient({ network: 'testnet', baseUrl: 'https://fullnode.testnet.sui.io:443' });

function suiSigner(keypair: Signer) {
  return {
    async signAndExecute(tx: Transaction) {
      tx.setSenderIfNotSet(keypair.toSuiAddress());
      const result = await client.signAndExecuteTransaction({
        transaction: tx, signer: keypair, include: { effects: true },
      });
      const data = (result.Transaction ?? result.FailedTransaction)!;
      if (!data.status.success) {
        throw Object.assign(new Error(data.status.error.message), { digest: data.digest });
      }
      const created = data.effects?.changedObjects.find(o => o.idOperation === 'Created');
      return { digest: data.digest, objectId: created?.objectId ?? null };
    },
  };
}
```

### 2. Create a pass, preview, execute, revoke

```ts
async function run(issuer: Signer, agent: Signer, merchant: string) {
  const sdk = new EdgePass({ network: 'testnet' });

  // The issuer signs once to grant authority.
  const created = await sdk.create({
    agent: agent.toSuiAddress(),
    budget: 10n * MIST_PER_SUI,
    escalateAbove: MIST_PER_SUI,          // SDK review threshold
    maxPerTransaction: 3n * MIST_PER_SUI, // enforced on chain
    velocityCap: 5,                       // 0 = unlimited
    velocityWindowMs: 60_000,
    approvedMerchants: [merchant],
    expiryMs: 60 * 60 * 1000,
  }, suiSigner(issuer));

  const pass = await sdk.fetch(created.id);
  if (!pass || !isV2(pass)) throw new Error('v2 pass not found');

  const request = { merchant, amount: MIST_PER_SUI / 2n };
  console.log(sdk.validate(pass, request));              // preview
  console.log(sdk.simulate(pass, [request]).summary);    // batch preview

  const outcome = await sdk.execute(pass, request, suiSigner(agent));
  switch (outcome.status) {
    case 'approved':  console.log('authorized', outcome.digest); break;
    case 'escalated': console.log('needs review', outcome.reason); break;
    case 'blocked':   console.log('rejected', outcome.reason); break;
    case 'error':     console.log('check before retrying', outcome.code, outcome.digest); break;
  }

  await sdk.revoke(pass, suiSigner(issuer));
}
```

## Handling outcomes

| `status` | Meaning | What to do |
|---|---|---|
| `approved` | The authorization executed on chain | Settle once, keyed to your own payment ID |
| `escalated` | Above `escalateAbove`; nothing was submitted | Route to a human. Repeating the call escalates again |
| `blocked` | Rejected by policy | Stop |
| `error` | Not authorized, or the result is unknown | Read `code` |

| `error` code | Safe to retry? |
|---|---|
| `NOT_SUBMITTED` | Yes, after fixing the cause |
| `EXECUTION_FAILED` | Yes. It aborted on chain and consumed no budget |
| `UNKNOWN_STATUS`, `NETWORK_FAILURE`, `SIGNING_FAILURE`, `OBJECT_NOT_FOUND`, `UNKNOWN` | Not until you have checked the chain |
| `UNEXPECTED_EXECUTION` | No. Budget was consumed (diagnostic mode only) |

## Human approval

`escalated` stops execution, and the SDK has no override flag. Escalation is also **not enforced on chain**: an agent that calls the contract directly can spend up to `maxPerTransaction`. Set that limit to what the agent may spend unsupervised. For larger payments the issuer can grant a [single-use pass](https://github.com/fluturecode/edge/blob/main/packages/sdk/DOCS.md#approving-an-escalated-payment).

## Integration boundaries

| Helper | What it does | What you supply |
|---|---|---|
| `createWithFireblocks` | Takes destination and value from your lookup, screens, authorizes once per idempotency key, then calls `settle` | The lookup, the provider call, a durable store, provider-side deduplication |
| `ComplianceEngine` | Combines risk signals into allow, review or block | The screening provider. With none configured, everything passes |
| `parseDynamicJWT` | Reads Dynamic identity claims | `verifyFn` for signature checks. **Without it, tokens are not authenticated** |
| `WalrusAudit` | Writes and reads audit bundles | A funded signer. Nothing is written automatically; storage expires |

The default idempotency registry is in memory: it does not survive restarts or coordinate workers. A failed settlement does not restore on-chain budget.

## Templates

Amounts are in **SUI**, not dollars.

| Template | Budget | Review above | Max per tx | Actions per window | Expiry |
|---|---|---|---|---|---|
| `festival` | 300 | 50 | 200 | 20 / 1 h | 48 h |
| `gaming` | 50 | 2 | 10 | 50 / 10 min | 4 h |
| `subscription` | 200 | 20 | 50 | 5 / 24 h | 30 d |
| `defi` | 10,000 | 500 | 2,000 | 10 / 1 h | 7 d |
| `enterprise` | 50,000 | 1,000 | 10,000 | 100 / 1 h | 30 d |
| `x402` | 1,000 | 10 | 200 | 30 / 5 min | 24 h |

```ts
EdgePass.fromTemplate('gaming', { agent: agentAddress, approvedMerchants: [merchant] });
```

## Migrating from v1

v1 passes can be fetched, inspected and revoked, not created or spent against. In v2, `escalateThreshold` became `escalateAbove`, `maxPerTransaction` is required, merchants are addresses and config is no longer nested. See [the migration notes](https://github.com/fluturecode/edge/blob/main/packages/sdk/DOCS.md#v1--v2-migration-notes).

MIT License
