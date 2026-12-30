# ADR 0004: Amounts must be positive u64 `bigint` values

Status: Proposed (2026-12-30)

## Context

Zero, negative, NaN and `number` values passed the local preview.

## Decision

`validate`, `simulate` and `execute` block them. `create()` requires non-negative u64 `bigint` money fields and non-negative integer counts and durations.

## Alternatives

Coerce `number` to `bigint`: hides precision loss above 2^53.

## Consequences

Stricter than the contract, which accepts zero. JavaScript callers who passed `number` amounts successfully in 2.0.0 are now blocked. `ComplianceEngine.screen` does not validate amounts.
