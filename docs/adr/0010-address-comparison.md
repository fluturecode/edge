# ADR 0010: Compare merchant addresses in canonical form

Status: Proposed (2026-12-30)

## Context

The chain returns padded lowercase addresses; short or mixed-case forms of an approved address were blocked locally.

## Decision

Normalize both sides of `0x` values that form a valid Sui address. Compare anything else exactly.

## Alternatives

Require callers to normalize: easy to get wrong.

## Consequences

The local check matches Move's view of an address. The idempotency fingerprint still compares strings exactly.
