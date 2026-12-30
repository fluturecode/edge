# ADR 0006: Authorize once per key, hold unknown results

Status: Proposed (2026-12-30)

## Context

`createWithFireblocks` debited again on retry, returned one payment's result for another with the same key, and let concurrent calls both debit.

## Decision

Compare merchant, amount and pass ID against the recorded intent, and the looked-up destination and `amountUSD` (ADR 0016). Reuse the recorded authorization on retry, after checking the supplied pass is active and unexpired. Refuse a second in-process call for a key in flight. After an unknown result, refuse until `registry.clear(key)`.

## Alternatives

A persistent async store: needs a new public interface (see the roadmap). A new intent phase for unknown results: breaks exhaustive switches, so an intent with an empty digest is used.

## Consequences

Single process and in memory only. Two processes, two registries or a restart can authorize and settle twice. The revocation recheck is only as fresh as the pass the caller supplies. Operators must reconcile unknown results by hand.
