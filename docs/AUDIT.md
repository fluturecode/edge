# Edge SDK audit — December 2026

Baseline: `main` at `2735664`, `@edge-protocol/sdk` 2.0.0. Fixes are on `feat/edge-sdk-governance-modernization`.

## Executive summary

The Move module does what its core claims say: its limits are applied on chain and its 11 tests pass. The problems are in the TypeScript layer and the documentation. The most serious:

1. `createWithFireblocks` paid whatever `destinationAddress` and `amountUSD` the request carried: neither was bound to the authorized merchant and amount.
2. `createWithFireblocks` consumed budget again on every settlement retry, and returned one payment's success for a different payment sharing its key.
3. With the default `onChainDenials: true`, a submission that succeeded was reported as `blocked`, although budget was consumed.
4. ESM `import` of the published package fails.
5. `WalrusAudit.write()` throws after a successful upload.
6. The documentation claimed upgrade-proof limits, automatic audit records and a working approval flow. None of these are true.

The supplied patch is sound on validation, simulation, denial defaults and exports. It does not touch items 1, 2, 5 or most of 6.

## Baseline

| Check | Result on `main` |
|---|---|
| SDK tests | 39 passed |
| Move tests | 11 passed (`edge_pass_v2`; `edge_pass` v1 has none) |
| `tsc` build | Passed |
| Published 2.0.0 vs `main` | Runtime JavaScript identical to a fresh build. Also ships stale `test`, `e2e.testnet` and `move/client` output |
| Package IDs | All three exist on their networks |
| Testnet digests cited in docs | Not found on the public fullnode, so not re-verified |

## Findings

Severity reflects possible loss or a false security assumption. "Reproduced" means a test in `regression.test.ts` failed on `main`.

### Confirmed defects

| Finding | Evidence | Severity | Recommendation | Status |
|---|---|---|---|---|
| `merchant` and `destinationAddress` not bound: an approved merchant could be paired with any destination | `withFireblocks.ts` passed the request's field to `settle`. Reproduced | Critical | Application-supplied lookup | Fixed in `createWithFireblocks` |
| `amountUSD` not bound: the request set the settlement value independently of the authorized amount | Same. Reproduced | Critical | Same lookup | Fixed in `createWithFireblocks` |
| Deprecated `EdgePass.withFireblocks` has both fields unbound, and no screening or idempotency | `EdgePass.ts` | Critical for callers of it | Remove in 3.0.0 | Fixed (removed) |
| Compliance ran after authorization had already debited the budget | `withFireblocks.ts`. Reproduced | High | Screen first | Fixed |
| Source and published typings claimed use of Fireblocks' internal screening APIs; the adapter only calls the supplied function | `ComplianceEngine.ts`. Reproduced | High (false assurance) | Remove the claim | Fixed |
| A returned digest counts as `approved` without reading effects | `ExecutionEngine.execute` | High | Confirm effects on chain | **Open**; a throw or a recognisably failed result is rejected |
| Settlement retry re-authorizes | `withFireblocks.ts` called `sdk.execute` on each call. Reproduced | Critical | Reuse the authorization | Fixed |
| Reused key returns another payment's success | `isSettled` short-circuit ignored the request. Reproduced | Critical | Bind key to payment | Fixed |
| Concurrent same-key calls authorize twice | No lock before `execute`. Reproduced | High | In-flight guard | Fixed (one process) |
| Successful diagnostic call reported `blocked` | `ExecutionEngine.execute`. Reproduced | High | Report as error; default off | Fixed |
| Errors claim "NOT submitted" when unknown | `classifyError`. Reproduced | High | Say unknown; add codes | Fixed |
| Signer returning a failed result or no digest gives `approved` / successful revoke | `execute`, `revoke`. Reproduced | High | Check result; document contract | Fixed (partially; see risks) |
| ESM import fails | `exports` had no `import`/`default`. Reproduced on the tarball | High | Add `default` | Fixed |
| Invalid amounts pass preview (zero, negative, NaN, number) | `PolicyEngine.validate`. Reproduced | Medium | Require positive u64 bigint | Fixed |
| Simulation ignores velocity after an elapsed window | `simulate`. Reproduced | Medium | Roll once | Fixed |
| `WalrusAudit.write` throws after upload | Reads the HTTP publisher shape; the client returns `{ blobId }`. Reproduced | Medium | Read `blobId` | Fixed |
| Screening outage can approve | Score 50 passes if the review threshold is above 50. Reproduced | Medium | Force review | Fixed |
| Blocklist bypass by hex case; allowlist overrode blocklist | `ComplianceEngine.screen`. Reproduced | Medium | Normalize; blocklist first | Fixed |
| JWT without `exp` never expires; `verifyFn` never got the token, so could not check a signature | `parseDynamicJWT`. Reproduced | Medium | Require `exp`; pass token | Fixed |
| JWT unverified by default; issuer check is a substring match | Same | Medium | Require `verifyFn` in a major | `verifyFn` now required; substring issuer check **open** |
| `fetch` trusts any package's `edge_pass_v2` | `fetchPass`. Reproduced | Medium | Check the full type | Fixed |
| Async listener rejection unhandled | `emit`. Reproduced | Low | Catch | Fixed |
| Equivalent address forms blocked locally | `includes()`. Reproduced | Low | Normalize | Fixed |
| Published package contains stale files | Build never cleared `dist` | Low | Clean on build | Fixed |
| Dead options: `enokiApiKey`, `googleClientId`, `sanctionsEnabled`, `amlEnabled` | No readers in `src` | Low | Make optional / document | Documented |

### Documentation claims that were wrong

| Claim | Reality | Status |
|---|---|---|
| "No contract upgrade can change that" | Testnet v2 `UpgradeCap` is `compatible`, held by `0x1369…5634` (not the deployer address in `HANDOFF.md`) | Corrected |
| Quickstarts on `mainnet` | v2 is not deployed there | Corrected |
| Fireblocks provider uses internal screening APIs | It calls only your `screeningFn` | Removed |
| Demo approval then executes | `execute` returns `escalated` again | Removed |
| Every outcome is written to Walrus | Nothing writes automatically; blobs expire | Corrected |
| Retry "won't double-count" budget | It did | Corrected and fixed |
| Rolling rate window | Fixed window; up to 2x cap across a boundary | Corrected |
| Bound pass cannot be used outside the session | Binding is a local object field | Corrected |
| Dollar template amounts | Templates are in SUI | Corrected |
| `apps/web/.env.example` | Does not exist | Corrected |
| Unsupported metrics and competitor tables | No evidence in the repository | Removed |

### Risks outside the SDK (not changed)

| Finding | Evidence | Severity | Recommendation | Status |
|---|---|---|---|---|
| Demo sends the zkLogin ephemeral private key to its server, and stores it in `localStorage` | `apps/web/lib/signer.ts`, `api/sign/route.ts` | High for the demo | Sign in the browser | Open |
| Contract workflow can publish to mainnet with no approval gate, and installs whatever Sui release is newest | `deploy-contract.yml` | Medium | Environment protection, pinned version | Open |
| Publish workflow does not check tag against version and installs without a frozen lockfile | `publish-sdk.yml` | Low | Verify both | Open |
| Two lockfiles | root and `packages/sdk` | Low | Keep the root one | Open |

## Review of the supplied patch

| Recommendation | Verdict | Reason |
|---|---|---|
| Positive-u64 amount check | Accept | Real gap. Extended to `create()` fields |
| Roll the window once in `simulate` | Accept | Correct fix |
| `onChainDenials` default `false` | Accept | Submitting can spend budget when client and chain disagree |
| Unexpected success reported as error | Modify | Also returns `digest` as a field, not only in the text |
| Keep invalid amounts local | Accept | |
| Remove "NOT submitted" wording | Modify | Wording alone does not help code decide; added error codes and confirmed-abort handling |
| `exports` with `types` + `default` | Accept | Verified. Added `typesVersions`, `engines`, clean build |
| Remove the mid-run test summary | Accept | It reported "all passing" before the event tests ran |
| e2e sets `onChainDenials: true` | Accept | |
| Test count and version-neutral types comments | Accept | |
| Root README rewrite | Modify | Accurate, but dropped use of Sui, deployments, repository layout, roadmap and demo notes; references a missing `.env.example` |
| SDK README rewrite | Modify | Dropped templates, migration, a signer example and helper documentation. A reader could not complete a testnet transaction from it |
| DOCS integration examples replaced with a preview function | Reject | Restored and corrected the existing examples |
| DOCS architecture and security sections collapsed | Reject | Production guidance is useful; corrected it instead |
| Competitive tables removed | Accept | Unverified |

## Architecture assessment

| Component | Belongs in | Note |
|---|---|---|
| `PolicyEngine` | Core | Pure and dependency-light. Keep it the single local rule set |
| `ExecutionEngine`, `EdgePass` | Core | `EdgePass` holds an unused client |
| Move contracts | Core | Authoritative. Stores unit-less `u64` counters |
| React hooks | Optional subpath | Fine as is; React is an optional peer |
| `IdempotencyRegistry` | Application (Edge Payments) | Needs persistence and async; keep the in-memory one for development |
| `createWithFireblocks` | Application or `@edge-protocol/settlement` | Generic orchestration under a provider's name |
| `ComplianceEngine` | Optional package / application | Nothing in it is specific to authorization |
| `DynamicIdentityEngine` | Optional package | Vendor-specific; not enforced on chain |
| `WalrusAudit` | Optional subpath | Pulls `@mysten/walrus` into every install |

The SDK imports no Fireblocks, Chainalysis or Dynamic libraries, so the coupling is in naming and surface area rather than dependencies. Moving these out is a major-version change; nothing was moved.

**`AuthorizationProvider` interface:** premature here. There is one implementation, and `authorize()` over `PaymentIntent` would import payment concepts (currency, beneficiary, settlement state) the contract does not have. Define it in Edge Payments as that application's port, with an Edge adapter. `getRemainingBudget(passId)` is already `fetch` plus `remainingBudget`.

## Compatibility

`createWithFireblocks` breaks: it requires `resolveSettlement`, and requests must drop `destinationAddress` and `amountUSD`. The static `EdgePass.withFireblocks` is removed and `parseDynamicJWT` requires `verifyFn`. No module export was removed, no status added, and no contract or package ID changed. Other behaviour changes too; the list is in the [changelog](../packages/sdk/CHANGELOG.md). The ones most likely to affect a user:

- Every `createWithFireblocks` caller must change code.
- Callers of `EdgePass.withFireblocks`, or of `parseDynamicJWT` without a verifier, must change code.
- Code reading `digest`/`abortCode` from `blocked` must now set `onChainDenials: true`.
- JavaScript callers passing `number` amounts are now blocked.
- Settlement flows that retried after an unknown authorization must now reconcile and `clear` the key.
- `PendingIntent` gained an optional field; `TransactionOutcome`'s `error` variant gained two.
- `enokiApiKey` became optional, which affects only code that reads it from the config type.

## Recommended version: 3.0.0

`createWithFireblocks` has a new required option and refuses fields it used to require, so callers must change code. That is a major release under semantic versioning. `^2.0.0` users will not receive these fixes until they upgrade, so say so in the release notes and consider deprecating 2.0.0 on npm. `packages/sdk/package.json` is set to 3.0.0; publishing is covered in [RELEASE.md](RELEASE.md).

2.0.0 docs promised approval resolution "in 2.1". This release does not include it.

## Remaining technical risks

What `createWithFireblocks` does not protect against on chain:

- **Destination and settlement value are not on chain.** The contract checks the merchant address and a `u64` amount. Nothing on chain relates them to `destinationAddress` or `amountUSD`.
- **The agent key can bypass the wrapper.** Whoever holds it can call `execute_transaction` directly: any amount up to `maxPerTransaction`, to any approved merchant, within budget and velocity, with no lookup, screening, idempotency or escalation.
- **Screening is not enforced or recorded on chain.**
- **A shared process is not a boundary.** An agent that can write the lookup's data, hold the provider credentials or run code in the application process can redirect a payment or call the provider itself.
- **No coins move.** Edge records an authorization; settlement happens elsewhere and can differ from it.

Other risks:

- No external audit of the Move or TypeScript code.
- Upgrade authority over the testnet package is a single address.
- Escalation is advisory to any agent that calls the contract directly.
- A signer that returns a digest for a failed transaction still yields `approved`.
- Idempotency is lost on restart and not shared between workers. After a restart, a retry authorizes again.
- Error classification still depends on message text.
- `create()` can throw after succeeding, inviting a duplicate pass.
- The contract accepts `amount == 0`, consuming a velocity slot; only the SDK rejects it.
- The React hooks are type-checked but have no tests.
- Live coverage is one testnet smoke test ([steps](SMOKE_TEST.md), 2026-12-30): create, an approved payment, a local and an on-chain merchant rejection, revoke, and rejection after revocation. `createWithFireblocks`, screening, JWT checks, the other contract limits and the web demo's browser flow have not been run live.

Smoke test transactions, pass `0xf115088c3ad2e7ecb04582a3d22780f1428152baaa2cef39b7b84fd5c17585ce`: approved [`DWuZ2tWP…`](https://suiscan.xyz/testnet/tx/DWuZ2tWPcab4QfjCxuuo46yQwompaZ2i8WG5fb26KT2Q), abort 3 [`AJvjoHVG…`](https://suiscan.xyz/testnet/tx/AJvjoHVG9Y7DcBytmdpj8nPXdnczCpVPMz7YgWSywz2Y), revoke [`7isbZKki…`](https://suiscan.xyz/testnet/tx/7isbZKkiwJwbELijwPGF9tn6k3axqaXrUyLeRTeGSkmA), abort 1 [`CZZhdZet…`](https://suiscan.xyz/testnet/tx/CZZhdZetZEUrwiGteWqHu3ST65jSPyN8tvSfsGXkUEpR).
