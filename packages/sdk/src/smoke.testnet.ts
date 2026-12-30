// Testnet smoke test: create, execute, blocked calls, revoke. Sends real
// testnet transactions. See docs/SMOKE_TEST.md.

import { SuiGrpcClient } from '@mysten/sui/grpc';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { Transaction } from '@mysten/sui/transactions';

import { EdgePass } from './core/EdgePass';
import { ABORT_CODES, EdgePassObjectV2 } from './utils/types';
import { NETWORK_URLS } from './utils/constants';

const GAS_BUDGET = BigInt(10_000_000); // matches the SDK's DEFAULT_GAS_BUDGET
const link = (digest: string) => `https://suiscan.xyz/testnet/tx/${digest}`;

function check(condition: boolean, label: string, detail?: unknown) {
  if (!condition) {
    throw new Error(`FAIL: ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`}`);
  }
  console.log(`  PASS  ${label}`);
}

async function main() {
  const secret = process.env.SMOKE_SECRET_KEY;
  if (!secret) throw new Error('Set SMOKE_SECRET_KEY to a throwaway testnet key (suiprivkey...). See docs/SMOKE_TEST.md.');

  const keypair = Ed25519Keypair.fromSecretKey(secret);
  const address = keypair.toSuiAddress();
  const merchant = Ed25519Keypair.generate().toSuiAddress();   // nothing is paid to it
  const stranger = Ed25519Keypair.generate().toSuiAddress();
  const client = new SuiGrpcClient({ network: 'testnet', baseUrl: NETWORK_URLS.testnet });

  console.log(`Wallet (issuer and agent): ${address}`);

  let gasCoin: { objectId: string; version: string; digest: string } | undefined;
  let signed = 0;

  // Gas price and payment are set explicitly so that a call which will abort is
  // still submitted and gets a digest, instead of failing in pre-flight simulation.
  const signAndExecute = async (tx: Transaction) => {
    signed++;
    tx.setSender(address);
    const { referenceGasPrice } = await client.getReferenceGasPrice();
    tx.setGasPrice(Number(referenceGasPrice));
    if (!gasCoin) {
      const { objects } = await client.listCoins({ owner: address, coinType: '0x2::sui::SUI' });
      const coin = objects.find(c => BigInt(c.balance) >= GAS_BUDGET * BigInt(10));
      if (!coin) throw new Error(`Need one SUI coin of at least 0.1 SUI on testnet for ${address}`);
      gasCoin = { objectId: coin.objectId, version: coin.version, digest: coin.digest };
    }
    tx.setGasPayment([gasCoin]);

    const result = await client.signAndExecuteTransaction({ transaction: tx, signer: keypair, include: { effects: true } });
    const data = (result.Transaction ?? result.FailedTransaction)!;
    const gas = data.effects?.gasObject;
    if (gas?.outputVersion && gas.outputDigest) {
      gasCoin = { objectId: gas.objectId, version: gas.outputVersion, digest: gas.outputDigest };
    }
    await client.waitForTransaction({ digest: data.digest });

    if (data.status.success === false) {
      throw Object.assign(new Error(data.status.error.message), { digest: data.digest });
    }
    const created = data.effects?.changedObjects.find(o => o.idOperation === 'Created');
    return { digest: data.digest, objectId: created?.objectId ?? null };
  };
  const signer = { signAndExecute };

  const sdk = new EdgePass({ network: 'testnet' });
  const diagnostic = new EdgePass({ network: 'testnet', onChainDenials: true });

  const read = async (id: string): Promise<EdgePassObjectV2> => {
    const pass = await sdk.fetch(id);
    if (!pass || pass.version !== 'v2') throw new Error(`Could not read pass ${id}`);
    return pass;
  };

  console.log('\n1. Create');
  const created = await sdk.create({
    agent: address,
    budget: BigInt(1000),
    escalateAbove: BigInt(500),
    maxPerTransaction: BigInt(500),
    velocityCap: 0,
    velocityWindowMs: 0,
    approvedMerchants: [merchant],
    expiryMs: 60 * 60 * 1000,
  }, signer);
  check(!!created.initialSharedVersion, 'pass created and readable', created);
  console.log(`        pass ${created.id}`);

  console.log('\n2. Execute');
  const approved = await sdk.execute(created, { merchant, amount: BigInt(100) }, signer);
  check(approved.status === 'approved', 'payment approved', approved);
  if (approved.status === 'approved') console.log(`        ${link(approved.digest)}`);
  let pass = await read(created.id);
  check(pass.spent === BigInt(100), 'chain shows spent = 100', pass);

  console.log('\n3. Blocked calls');
  const before = signed;
  const local = await sdk.execute(pass, { merchant: stranger, amount: BigInt(100) }, signer);
  check(local.status === 'blocked' && signed === before, 'unapproved merchant blocked locally, nothing signed', local);

  const onChain = await diagnostic.execute(pass, { merchant: stranger, amount: BigInt(100) }, signer);
  check(onChain.status === 'blocked' && onChain.abortCode === ABORT_CODES.EMerchantNotApproved && !!onChain.digest,
    'contract rejects the unapproved merchant (abort 3)', onChain);
  if (onChain.status === 'blocked' && onChain.digest) console.log(`        ${link(onChain.digest)}`);

  console.log('\n4. Revoke');
  const revoked = await sdk.revoke(pass, signer);
  console.log(`        ${link(revoked.digest)}`);
  pass = await read(created.id);
  check(pass.active === false, 'chain shows the pass inactive', pass);

  const after = await diagnostic.execute(pass, { merchant, amount: BigInt(100) }, signer);
  check(after.status === 'blocked' && after.abortCode === ABORT_CODES.EPassInactive && !!after.digest,
    'contract rejects a payment after revocation (abort 1)', after);
  if (after.status === 'blocked' && after.digest) console.log(`        ${link(after.digest)}`);

  pass = await read(created.id);
  check(pass.spent === BigInt(100), 'spent is still 100', pass);

  console.log('\nAll checks passed.');
}

main().catch(error => {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
});
