# ADR 0011: Simulate a batch at a single instant

Status: Proposed (2026-12-30)

## Context

After an elapsed window, each simulated request saw a fresh window.

## Decision

Read the clock once, roll an elapsed window once, and count later requests against it. `velocityStatus` takes an optional `now`.

## Alternatives

Model a time per request: the batch carries no timestamps.

## Consequences

A batch that would really span several windows is previewed conservatively.
