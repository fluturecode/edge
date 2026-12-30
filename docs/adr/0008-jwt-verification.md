# ADR 0008: Require `exp`; keep verification opt-in for now

Status: Superseded by ADR 0017 (2026-12-30)

## Context

A token without `exp` never expired, and `verifyFn` was not given the token, so it could not check a signature.

## Decision

Reject a missing or non-numeric `exp`. Pass the raw token as a second argument to `verifyFn`. Document that without `verifyFn` nothing is authenticated.

## Alternatives

Require `verifyFn` now: breaks every current caller. Built-in JWKS verification: adds key fetching and caching to the SDK.

## Consequences

**Unsigned and forged tokens are still accepted by default.** Requiring verification belongs in a major release.
