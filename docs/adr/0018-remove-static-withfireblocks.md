# ADR 0018: Remove `EdgePass.withFireblocks`

Status: Proposed (2026-12-30)

## Context

The deprecated helper settled to the request's `destinationAddress` and `amountUSD`, with no screening or idempotency.

## Decision

Remove it in 3.0.0. `createWithFireblocks` is the replacement.

## Alternatives

Keep it deprecated: leaves the unbound path open. Turn it into a wrapper: it has no idempotency key or lookup to pass on.

## Consequences

Callers stop compiling and must supply `resolveSettlement` and an idempotency key.
