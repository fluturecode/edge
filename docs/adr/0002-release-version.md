# ADR 0002: Release as 2.1.0

Status: Proposed (2026-12-30)

## Context

The branch adds exports and optional fields and changes defaults and failure behaviour. `package.json` still says 2.0.0.

## Decision

Propose 2.1.0, with the behaviour changes listed first in the changelog. No version bump until the release scope is approved.

## Alternatives

2.0.1: new API surface rules out a patch. 3.0.0: the strict semver reading, since a default changed and `^2.0.0` users receive 2.1.0 automatically. It would protect anyone who depends on denial digests, at the cost of leaving `^2.0.0` users on the unfixed defects until they upgrade by hand.

## Consequences

Some users may see new `blocked` or `error` results after a routine update. Choose 3.0.0 if any known user relies on the old behaviour. 2.0.0 documentation promised approval resolution in 2.1, which this release does not deliver.
