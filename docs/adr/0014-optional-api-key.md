# ADR 0014: `enokiApiKey` is optional

Status: Proposed (2026-12-30)

## Context

The type required a key that the SDK never reads.

## Decision

Make it optional in `EdgeSDKConfig` and the React hook config.

## Alternatives

Remove it: breaks callers that pass it.

## Consequences

Code that reads it back from the config type must handle `undefined`.
