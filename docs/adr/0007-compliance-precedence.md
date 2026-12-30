# ADR 0007: Screening fails toward review or block

Status: Proposed (2026-12-30)

## Context

The allowlist overrode the blocklist, hex case bypassed both, and a provider outage approved when the review threshold was above 50.

## Decision

Check the blocklist first. Compare `0x` hex case-insensitively, other formats exactly. An unavailable provider forces review.

## Alternatives

Block on outage: stops all payments when a provider is down. Make it configurable: not needed yet.

## Consequences

Outages now create review work. Screening still runs after authorization in `createWithFireblocks`, so a refusal does not restore budget. No providers configured still means everything passes. `sanctionsEnabled` and `amlEnabled` remain unused.
