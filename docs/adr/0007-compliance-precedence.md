# ADR 0007: Screening runs first and fails toward review or block

Status: Proposed (2026-12-30)

## Context

The allowlist overrode the blocklist, hex case bypassed both, and a provider outage approved when the review threshold was above 50.

## Decision

In `createWithFireblocks`, screen before authorization on every attempt. Check the blocklist first. Compare `0x` hex case-insensitively, other formats exactly. An unavailable provider forces review.

## Alternatives

Block on outage: stops all payments when a provider is down. Make it configurable: not needed yet.

## Consequences

Outages now create review work. A refused new payment debits nothing; a refusal on a retry does not restore the earlier debit. The result can age between screening and settlement within one call, and it takes precedence over policy outcomes. No providers configured still means everything passes. `sanctionsEnabled` and `amlEnabled` remain unused.
