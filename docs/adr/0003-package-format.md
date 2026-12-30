# ADR 0003: CommonJS build served to both module systems; Node 22.12+

Status: Proposed (2026-12-30)

## Context

`exports` had only a `require` condition, so ESM import failed. `@mysten/sui` is ESM-only and declares Node 22 or later. The published tarball held stale build output.

## Decision

Keep one CommonJS build and expose it through `types` plus `default`. Add `typesVersions` for `node10` resolution, `engines.node >=22.12.0`, clear `dist` before each build, check both import styles in `test:package`, and run publish CI on Node 22.

## Alternatives

Dual ESM and CJS builds: two copies of classes and of the process-wide registry. ESM only: breaks current `require` users.

## Consequences

CommonJS loads the ESM dependency through `require(esm)`, hence the 22.12 floor. `engines` is stricter than 2.0.0 and can fail installs that enforce it.
