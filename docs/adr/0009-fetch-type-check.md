# ADR 0009: `fetch()` accepts only the configured package

Status: Proposed (2026-12-30)

## Context

Any package can define an `edge_pass_v2` module, and `fetch()` trusted the fields it found.

## Decision

Compare the full struct type with the configured package ID for the network. Throw otherwise, including when no ID is configured.

## Alternatives

Warn only: callers do not read warnings.

## Consequences

Someone using their own deployment must set `EDGE_PACKAGE_ID` before fetching.
