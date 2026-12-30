# Edge Protocol

**Delegated spending authorization for AI agents on Sui.** Give agents your rules, not your keys.

[TypeScript SDK](packages/sdk/README.md) · [API reference](packages/sdk/DOCS.md) · [Move contract](contracts/navis/sources/edge_pass_v2.move) · [npm](https://www.npmjs.com/package/@edge-protocol/sdk) · [Web demo](https://edge-web-cyan.vercel.app)

> **Status:** v2 passes run on **Sui testnet only**. Mainnet supports fetching, inspecting and revoking existing v1 passes. The project has not had an external security audit.

## The problem

Teams that let software agents spend money usually pick between giving the agent a wallet, approving every payment by hand, or writing policy code inside each application. The first has no limit, the second removes the automation, and the third is rebuilt each time and only holds while that application behaves.

Edge puts the limits in an object the agent cannot rewrite. An issuer grants authority once. The agent acts inside it with its own key.

**For:** developers of agent runtimes, payment orchestration and financial automation who need spending authority that is scoped, revocable and verifiable.

## What an EdgePass enforces

| Rule | Enforced by |
|---|---|
| Total budget | Move contract |
| Maximum per transaction | Move contract |
| Actions per time window | Move contract |
| Approved merchant addresses (removable, never added through this module) | Move contract |
| Expiry | Move contract |
| Revocation by the issuer | Move contract |
| Only the named agent may spend; only the issuer may revoke | Move contract |
| Human review above a threshold | **SDK only** |
| Screening, identity, settlement | **Your application**, with optional SDK helpers |

Example, for a pass with a 10 SUI budget, review above 1 SUI and a 3 SUI maximum:

| Request | Outcome | Effect |
|---|---|---|
| 0.5 SUI to an approved merchant | `approved` | The pass records 0.5 SUI of usage |
| 2 SUI to an approved merchant | `escalated` | Stops for review |
| 4 SUI to an approved merchant | `blocked` | Over the hard limit |
| 0.5 SUI to an unknown address | `blocked` | Not on the allowlist |

## Authorization lifecycle

```
Issuer ── create_pass ──▶ EdgePass (shared Sui object)
                              ▲                 │
Agent ── request ──▶ SDK check ── execute ──────┘ counters updated, event emitted
                        │                       │
                        ├─ blocked              ▼
                        └─ escalated      Your application settles the payment
Issuer ── revoke_pass / remove_merchant ──▶ takes effect on the next execution
```

The SDK check is a preview that avoids wasted transactions. The contract is the boundary: it applies the hard limits again at execution, even if the agent bypasses the SDK.

**Edge does not move money.** `execute_transaction` updates `spent` and emits `TransactionExecuted`. Settlement happens separately and can fail independently; the two are not atomic.

## Why Sui

- **Object model.** Each pass is its own object with its own state, referenced by ID and shared between issuer and agent, with rights checked against the sender.
- **Atomic execution.** The checks and the counter update happen in one transaction; a failed assertion changes nothing.
- **Programmable transaction blocks, sponsored transactions and zkLogin.** The web demo uses zkLogin for sign-in. When deriving a zkLogin address, use the salt for that login (the demo gets it from Enoki); a hardcoded zero salt derives a different address.

## Payment providers

```
Edge (may this agent spend this?)  →  your orchestration  →  provider or rail (move the money)
```

Edge is a policy layer that sits in front of custody and payment rails such as Fireblocks or x402. `createWithFireblocks()` takes your own destination lookup and `settle` callback; no provider SDK is bundled, and no integration here has been certified by the provider. Stripe, Plaid and Zero Hash integrations do not exist.

## Implemented and planned

**Implemented**

- `edge_pass_v2` Move module (11 Move tests) on Sui testnet; `edge_pass` v1 on mainnet and testnet
- TypeScript SDK: create, fetch, preview, simulate, execute, revoke, events, templates, React hooks
- Helpers: settlement idempotency (single process), risk screening, Dynamic identity claims, Walrus audit storage
- Next.js demo with zkLogin and an LLM agent. Its settlement cards are simulated

**Not implemented** ([roadmap](docs/ROADMAP.md))

- Approval resolution for escalated requests
- Mainnet v2 deployment and an upgrade-authority decision
- Persistent, multi-worker idempotency and reconciliation
- Tokens other than a SUI-denominated counter
- MCP server, n8n nodes, managed review workflows

## Get started

```bash
npm install @edge-protocol/sdk
```

Start with the [local example](packages/sdk/README.md#try-it-locally-no-keys-no-network), then the [testnet walkthrough](packages/sdk/README.md#authorize-on-testnet).

## Develop

Node.js 22.12+ and pnpm, from the repository root:

```bash
pnpm install
pnpm --dir packages/sdk test          # offline tests, mocked signers
pnpm --dir packages/sdk test:package  # build and check ESM/CommonJS imports
cd contracts/navis && sui move test   # Move tests
```

`packages/sdk/src/e2e.testnet.ts` submits real testnet transactions and is not part of the test suite.

For the web demo, create `apps/web/.env.local` with `NEXT_PUBLIC_SUI_NETWORK=testnet`, `NEXT_PUBLIC_ENOKI_API_KEY`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_APP_URL`, `ENOKI_SECRET_KEY`, `ANTHROPIC_API_KEY` and `GOOGLE_API_KEY`, then run `pnpm --dir apps/web dev`. Variables without the `NEXT_PUBLIC_` prefix are server secrets. The demo keeps ephemeral zkLogin keys in browser storage and is not a production reference for key handling.

## Repository

```
apps/web/                    Next.js demo
packages/sdk/src/
  core/                      EdgePass, PolicyEngine, ExecutionEngine, idempotency, settlement wrapper
  compliance/                risk screening, Dynamic identity
  audit/                     Walrus audit storage
  react/                     hooks
contracts/navis/sources/     edge_pass.move (v1), edge_pass_v2.move (current)
docs/                        audit and roadmap
```

`edge_pass.move` stays in the repository: existing v1 passes depend on it.

## Deployments

| Module | Network | Package |
|---|---|---|
| `edge_pass_v2` | testnet | [`0xe781…361a`](https://suiscan.xyz/testnet/object/0xe781abc2d83f5400a2863501a40e0ed9c68f5af63c62f050c564bacaf495361a) |
| `edge_pass` (v1) | mainnet | [`0x2ad6…bbde`](https://suiscan.xyz/mainnet/object/0x2ad62ac22e74172cc2e33cbebd7471fb16403831b3bdd1143d51935cefd1bbde) |
| `edge_pass` (v1) | testnet | [`0x9f40…501d`](https://suiscan.xyz/testnet/object/0x9f4065009494aa5acd92a5c72a6c22ce80939b2bddae3b34345459bc98d2501d) |

The testnet v2 package is **upgradeable** (its `UpgradeCap` has the `compatible` policy). Whoever holds that capability can publish new code that operates on existing passes, so the module's limits are only as fixed as that key.

## Open source

The SDK, Move contracts and policy engine are MIT licensed. Managed review interfaces and enterprise reporting are possible future services.

Created by [@fluturecode](https://github.com/fluturecode) for Sui Overflow 2026.
