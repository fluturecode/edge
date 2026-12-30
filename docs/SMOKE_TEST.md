# Testnet smoke test

Creates a pass, makes a payment, checks that blocked calls are rejected, and revokes, using `packages/sdk/src/smoke.testnet.ts`. It submits **five testnet transactions** and pays gas. No coins move to the merchant: Edge only records authorizations. It is hard-coded to testnet.

## 1. Make a throwaway wallet

Never use a wallet that holds anything of value or has been used on mainnet.

```bash
sui client new-address ed25519 edge-smoke
```

It adds the key to your Sui keystore and prints the address and a recovery phrase. Keep the phrase off screen shares; you do not need it again.

## 2. Fund it

Open <https://faucet.sui.io>, choose testnet and paste the address. The script needs one SUI coin of at least 0.1 SUI.

## 3. Load the key without putting it in shell history

`sui keytool export` prints the private key, so do this where nobody can see or record your screen.

```bash
sui keytool export --key-identity edge-smoke     # prints suiprivkey...
read -rs "SMOKE_SECRET_KEY?Paste key: "; export SMOKE_SECRET_KEY    # zsh
# bash: read -rsp "Paste key: " SMOKE_SECRET_KEY; export SMOKE_SECRET_KEY
```

## 4. Run

From the repository root, on this branch, with Node.js 22.12+ and dependencies installed:

```bash
cd packages/sdk
node_modules/.bin/ts-node --compiler-options '{"module":"CommonJS"}' src/smoke.testnet.ts
```

## 5. Expected result

| Step | Check | Transaction |
|---|---|---|
| Create | Pass is readable: budget 1000, max 500, one merchant, expires in 1 hour | 1 |
| Execute 100 | `approved`; chain shows `spent = 100` | 2 |
| Unapproved merchant, default settings | `blocked`, nothing signed | none |
| Same call with `onChainDenials: true` | `blocked`, abort code 3, with digest | 3 (aborts) |
| Revoke | Chain shows `active = false` | 4 |
| Pay after revoke, `onChainDenials: true` | `blocked`, abort code 1, with digest | 5 (aborts) |
| Final read | `spent` is still 100 | none |

It ends with `All checks passed.` and exits 0. Open the printed links and confirm that transactions 3 and 5 show as failed and the others as successful. The script reads status from the same node it submits to, so the explorer is your independent check.

## If it fails

- `Need one SUI coin`: the faucet has not landed, or the balance is split into small coins.
- `FAIL: ...`: keep the whole output and any digest. After a create, the pass may still be active; it expires after an hour, and only counters are at stake.
- A network error or timeout: the last transaction may or may not have run. Check the wallet's history before rerunning. Each run creates a new pass.

## 6. Clean up

```bash
unset SMOKE_SECRET_KEY
sui client remove-address edge-smoke
```

## Not covered

`createWithFireblocks`, settlement, screening, JWT verification, the React hooks, the web demo, velocity, expiry and budget limits, and calls signed by someone who is not the agent.
