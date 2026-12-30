# ADR 0012: No approval override; document a single-use pass

Status: Proposed (2026-12-30)

## Context

Escalation is checked only by the SDK and stops execution.

## Decision

Add no flag or bypass. Document an issuer-created single-use pass, which the current contract enforces. Defer a first-class approval object to a new contract version.

## Alternatives

`approved: true` on the request: lets the agent approve itself. Change the contract now: out of scope and needs a new deployment.

## Consequences

The workaround is bound to merchant and maximum amount, not a payment intent, and does not reduce the standing pass's budget. An agent calling the contract directly can still spend up to `maxPerTransaction`.
