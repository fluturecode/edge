# ADR 0005: Keep four statuses; refine `error` with codes

Status: Proposed (2026-12-30)

## Context

`error` claimed nothing was submitted even when that was unknown, and failed results from signers could read as approvals.

## Decision

No new status. Add `NOT_SUBMITTED`, `EXECUTION_FAILED`, `UNKNOWN_STATUS` and `UNEXPECTED_EXECUTION`, plus optional `digest` and `abortCode`. Require signers to throw on failure. Reject a missing digest or a recognisably failed result. `revoke()` throws on those. The React hook refreshes after `error` as well as `approved`.

## Alternatives

A new `unknown` status: breaks exhaustive switches. Querying the chain to confirm every digest: an extra round trip and a new failure mode on each call.

## Consequences

**A digest is trusted.** The SDK does not read effects from the chain, so a signer that resolves with a digest for a failed transaction still yields `approved`. Error classification still depends on message text.
