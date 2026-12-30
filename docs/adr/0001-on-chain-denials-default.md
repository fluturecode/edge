# ADR 0001: `onChainDenials` defaults to `false`

Status: Proposed (2026-12-30)

## Context

In 2.0.0 the SDK submitted locally blocked requests so the Move abort was recorded. The local check and the chain can disagree (clock skew, a hand-built or stale snapshot, address formatting), and then the submission succeeds and consumes budget.

## Decision

Default to `false`. Keep `true` as an explicit diagnostic mode. A successful diagnostic submission returns `error` / `UNEXPECTED_EXECUTION` with the digest. Invalid amounts are never submitted.

## Alternatives

Keep `true` and only fix the reporting: budget can still be spent by a request the application believes is refused. Remove the feature: loses verifiable denials that users may rely on.

## Consequences

`blocked` outcomes have no digest or abort code by default. Upgrading is a behaviour change for anyone reading them.
