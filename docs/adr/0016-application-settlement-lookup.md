# ADR 0016: The application, not the agent, chooses destination and value

Status: Proposed (2026-12-30)

## Context

`createWithFireblocks` authorized `(merchant, amount)` but settled to the request's `destinationAddress` for its `amountUSD`. Neither was tied to what was authorized.

## Decision

- Require `resolveSettlement(merchant, amount)`, returning `{ destinationAddress, amountUSD }` or `undefined`.
- Refuse a request that carries either field, instead of ignoring it, so old call sites fail visibly.
- Refuse a missing, incomplete or throwing lookup before any on-chain call.
- Copy `merchant`, `amount`, `merchantLabel` and `metadata` once, so later mutation cannot change the payment.
- On a retry, look up again and refuse if the answer differs from the recorded intent. A settled key returns its recorded result without a lookup.
- Screen the looked-up destination before authorization (ADR 0007).

## Alternatives

Require `destinationAddress` to equal `merchant`: cannot express bank or off-chain destinations. Store destinations on chain: needs a contract change. A static map: cannot express per-invoice values. Use the new terms on retry: the first attempt may already have paid the old ones.

## Consequences

Breaking. Applications maintain a table keyed by merchant and exact amount, so variable amounts need the lookup to compute an entry. A legitimate change of terms mid-retry needs manual reconciliation and `registry.clear(key)`. The key cannot distinguish two invoices with the same merchant and amount; use one idempotency key per invoice.

## Not protected against on chain

- **Destination and settlement value are not on chain.** The contract checks the merchant address and a `u64` amount. Nothing on chain relates them to `destinationAddress` or `amountUSD`.
- **The agent key can bypass the wrapper.** Whoever holds it can call `execute_transaction` directly: any amount up to `maxPerTransaction`, to any approved merchant, within budget and velocity, with no lookup, screening, idempotency or escalation.
- **Screening is not enforced or recorded on chain.**
- **A shared process is not a boundary.** An agent that can write the lookup's data, hold the provider credentials or run code in the application process can redirect a payment or call the provider itself.
- **No coins move.** Edge records an authorization; settlement happens elsewhere and can differ from it.
