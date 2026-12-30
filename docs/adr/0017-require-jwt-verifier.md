# ADR 0017: `parseDynamicJWT` requires `verifyFn`

Status: Proposed (2026-12-30). Supersedes ADR 0008.

## Context

Without `verifyFn`, unsigned and forged tokens were accepted by default. 3.0.0 is already a breaking release (ADR 0002).

## Decision

Make `verifyFn` a required argument and throw at runtime if it is missing. Keep rejecting a missing `exp` and passing the raw token.

## Alternatives

Keep it optional (ADR 0008): forgeries stay accepted. Built-in JWKS verification: adds key fetching, caching and a dependency to the SDK.

## Consequences

Breaking for callers that omit it. The SDK still cannot tell whether a verifier really verifies: one returning `true` accepts forgeries. Signature, issuer and audience checks are the caller's job; the SDK's issuer check is still a substring match. A `DynamicIdentity` object built by hand bypasses parsing altogether.
