# ADR 0015: `WalrusAudit.write()` reports `isNew: true`

Status: Proposed (2026-12-30)

## Context

The code read the HTTP publisher's response shape and threw. The client's `writeBlob` returns `{ blobId, blobObject }`.

## Decision

Read `blobId`. Keep the `isNew` field and set it to `true`.

## Alternatives

Remove `isNew`: breaks the result type.

## Consequences

`isNew` no longer distinguishes anything. Verified against the installed types and a mock, not a live upload.
