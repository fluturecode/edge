# ADR 0002: Release as 3.0.0

Status: Proposed (2026-12-30). Replaces the earlier 2.1.0 proposal.

## Context

`createWithFireblocks` now requires `resolveSettlement` and refuses request fields that 2.0.0 required (ADR 0016). Defaults and failure behaviour also changed. `package.json` still says 2.0.0.

## Decision

Propose 3.0.0, with breaking changes listed first in the changelog. No version bump until the release scope is approved.

## Alternatives

2.1.0: not defensible once existing calls stop compiling. A 2.x patch with the non-breaking fixes, then 3.0.0: gets those fixes to `^2.0.0` users, at the cost of maintaining a second branch; worth doing if there are users who cannot upgrade soon.

## Consequences

`^2.0.0` users stay on the known defects until they upgrade by hand. The release should say so, and 2.0.0 can be deprecated on npm. A major release is also the chance to remove the deprecated `EdgePass.withFireblocks`, which is still unbound; that is not done. 2.0.0 documentation promised approval resolution in 2.1, which has not been delivered.
