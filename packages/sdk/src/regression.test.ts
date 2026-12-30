// Offline regression tests. No network access, keys or funds: signers, settlement
// callbacks and chain reads are all mocked.

import { EdgePass } from './core/EdgePass';
import { readFileSync } from 'fs';
import { PolicyEngine } from './core/PolicyEngine';
import { IdempotencyRegistry } from './core/IdempotencyRegistry';
import { createWithFireblocks } from './core/withFireblocks';
import { ComplianceEngine, createChainalysisProvider, createFireblocksComplianceProvider } from './compliance/ComplianceEngine';
import { parseDynamicJWT } from './compliance/DynamicIdentityBinding';
import { WalrusAudit } from './audit/WalrusAudit';
import { EdgePassObjectV2, TransactionRequest } from './utils/types';
import { EDGE_PACKAGE_ID } from './utils/constants';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.error(`  ✗ ${name}: ${e instanceof Error ? e.message : e}`);
    failed++;
  }
}

function equal<T>(actual: T, expected: T, message: string) {
  if (actual !== expected) throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
}

const pad = (hex: string) => '0x' + hex.padStart(64, '0');
const MERCHANT = pad('1');
const OTHER_MERCHANT = pad('2');

function makePass(overrides: Partial<EdgePassObjectV2> = {}): EdgePassObjectV2 {
  return {
    version: 'v2', id: pad('123'), initialSharedVersion: '1',
    issuer: pad('abc'), agent: pad('a9e'),
    budget: 1_000n, escalateAbove: 500n, maxPerTransaction: 800n,
    velocityCap: 0, velocityUsed: 0, windowMs: 0, windowStartMs: Date.now(),
    approvedMerchants: [MERCHANT, OTHER_MERCHANT],
    spent: 0n, active: true,
    createdAt: Date.now(), expiresAt: Date.now() + 3_600_000,
    ...overrides,
  };
}

function makeSigner(behaviour: () => Promise<any> = async () => ({ digest: 'DIGEST' })) {
  const signer = {
    calls: 0,
    signAndExecute: async (): Promise<any> => { signer.calls++; return behaviour(); },
  };
  return signer;
}

const sdkWith = (extra: Record<string, unknown> = {}) =>
  new EdgePass({ network: 'testnet', enokiApiKey: 'test', ...extra });

const paymentRequest = (over: Record<string, unknown> = {}) => ({
  merchant: MERCHANT, amount: 100n, ...over,
}) as any;

// Application-owned terms: (merchant, amount) -> destination and settlement value.
const DESTINATION = pad('d');
const lookup = (merchant: string, amount: bigint) =>
  merchant === MERCHANT && (amount === 100n || amount === 200n)
    ? { destinationAddress: DESTINATION, amountUSD: '1.00' }
    : undefined;

async function main() {
  console.log('\n📋 Amount validation');

  for (const [label, amount] of [
    ['zero', 0n], ['negative', -1n], ['above u64', 1n << 64n], ['number', 5], ['NaN', NaN],
  ] as const) {
    await test(`rejects ${label} amount without signing`, async () => {
      const request = { merchant: MERCHANT, amount } as unknown as TransactionRequest;
      const signer = makeSigner();
      equal(PolicyEngine.validate(makePass(), request).allowed, false, 'validate');
      equal(PolicyEngine.simulate(makePass(), [request]).blocked.length, 1, 'simulate');
      const outcome = await sdkWith({ onChainDenials: true }).execute(makePass(), request, signer);
      equal(outcome.status, 'blocked', 'execute');
      equal(signer.calls, 0, 'signer calls');
    });
  }

  await test('create() rejects a negative escalateAbove before signing', async () => {
    const signer = makeSigner();
    let message = '';
    await sdkWith().create({
      agent: pad('a9e'), budget: 10n, escalateAbove: -1n, maxPerTransaction: 5n,
      velocityCap: 0, velocityWindowMs: 0, approvedMerchants: [MERCHANT], expiryMs: 1000,
    }, signer).catch(e => { message = e.message; });
    equal(message.includes('escalateAbove'), true, `message "${message}"`);
    equal(signer.calls, 0, 'signer calls');
  });

  console.log('\n📋 Simulation and merchant matching');

  await test('an elapsed velocity window resets once per simulated batch', () => {
    const pass = makePass({ velocityCap: 2, velocityUsed: 2, windowMs: 60_000, windowStartMs: Date.now() - 120_000 });
    const request = { merchant: MERCHANT, amount: 1n };
    const plan = PolicyEngine.simulate(pass, [request, request, request]);
    equal(plan.approved.length, 2, 'approved');
    equal(plan.blocked.length, 1, 'blocked');
    equal(plan.totalSpend, 2n, 'total spend');
  });

  await test('short and padded forms of one address match', () => {
    equal(PolicyEngine.validate(makePass(), { merchant: '0x1', amount: 1n }).allowed, true, 'allowed');
  });

  console.log('\n📋 Execution outcomes');

  await test('local rejection does not invoke the signer by default', async () => {
    const signer = makeSigner();
    const outcome = await sdkWith().execute(makePass(), { merchant: pad('99'), amount: 1n }, signer);
    equal(outcome.status, 'blocked', 'status');
    equal(signer.calls, 0, 'signer calls');
  });

  await test('diagnostic submission that succeeds is not reported as blocked', async () => {
    const outcome = await sdkWith({ onChainDenials: true })
      .execute(makePass({ active: false }), { merchant: MERCHANT, amount: 1n }, makeSigner());
    equal(outcome.status, 'error', 'status');
    equal((outcome as any).code, 'UNEXPECTED_EXECUTION', 'code');
    equal((outcome as any).digest, 'DIGEST', 'digest');
  });

  await test('a network error does not claim nothing was submitted', async () => {
    const outcome = await sdkWith().execute(makePass(), { merchant: MERCHANT, amount: 1n },
      makeSigner(async () => { throw new Error('fetch failed'); }));
    equal(outcome.status, 'error', 'status');
    equal((outcome as any).reason.includes('NOT submitted'), false, 'reason');
  });

  await test('a confirmed abort carries its digest and EXECUTION_FAILED', async () => {
    const outcome = await sdkWith().execute(makePass(), { merchant: MERCHANT, amount: 1n },
      makeSigner(async () => { throw Object.assign(new Error('abort code: 4'), { digest: 'ABORTED' }); }));
    equal((outcome as any).code, 'EXECUTION_FAILED', 'code');
    equal((outcome as any).digest, 'ABORTED', 'digest');
    equal((outcome as any).abortCode, 4, 'abort code');
  });

  await test('a signer returning a failed result is not reported as approved', async () => {
    const outcome = await sdkWith().execute(makePass(), { merchant: MERCHANT, amount: 1n },
      makeSigner(async () => ({ digest: 'F', $kind: 'FailedTransaction' })));
    equal(outcome.status, 'error', 'status');
  });

  await test('a signer returning no digest is not reported as approved', async () => {
    const outcome = await sdkWith().execute(makePass(), { merchant: MERCHANT, amount: 1n },
      makeSigner(async () => ({})));
    equal(outcome.status, 'error', 'status');
  });

  await test('a failed revocation throws', async () => {
    let threw = false;
    await sdkWith().revoke(makePass(), makeSigner(async () => ({ digest: 'F', $kind: 'FailedTransaction' })))
      .catch(() => { threw = true; });
    equal(threw, true, 'threw');
  });

  await test('a rejected async listener is contained', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    const original = console.error;
    console.error = () => {};
    try {
      const sdk = sdkWith().on('blocked', async () => { throw new Error('listener'); });
      await sdk.execute(makePass(), { merchant: pad('99'), amount: 1n }, makeSigner());
      await new Promise(resolve => setTimeout(resolve, 20));
    } finally {
      console.error = original;
      process.off('unhandledRejection', onUnhandled);
    }
    equal(unhandled.length, 0, 'unhandled rejections');
  });

  console.log('\n📋 Settlement idempotency');

  const wrap = (signer: ReturnType<typeof makeSigner>, settle: () => Promise<unknown>,
                registry = new IdempotencyRegistry(), key = 'invoice-1', pass = makePass()) =>
    createWithFireblocks(pass, signer, sdkWith(), { idempotencyKey: key, registry, settle, resolveSettlement: lookup } as any);

  await test('retry after a settlement failure does not consume budget again', async () => {
    const signer = makeSigner();
    let attempts = 0;
    const run = wrap(signer, async () => { if (++attempts === 1) throw new Error('timeout'); return 'ok'; });
    await run(paymentRequest());
    const second = await run(paymentRequest());
    equal(second.outcome.status, 'approved', 'status');
    equal(signer.calls, 1, 'authorizations');
    equal(attempts, 2, 'settlement attempts');
  });

  await test('a key cannot be reused for a different payment', async () => {
    const signer = makeSigner();
    const run = wrap(signer, async () => 'ok');
    await run(paymentRequest());
    const other = await run(paymentRequest({ amount: 200n }));
    equal(other.outcome.status, 'error', 'status');
    equal(signer.calls, 1, 'authorizations');
  });

  await test('concurrent calls with one key authorize and settle once', async () => {
    const signer = makeSigner(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return { digest: 'DIGEST' };
    });
    let settlements = 0;
    const run = wrap(signer, async () => ++settlements);
    await Promise.allSettled([run(paymentRequest()), run(paymentRequest())]);
    equal(signer.calls, 1, 'authorizations');
    equal(settlements, 1, 'settlements');
  });

  await test('an unknown authorization result blocks blind retries', async () => {
    const signer = makeSigner(async () => { throw new Error('fetch failed'); });
    const run = wrap(signer, async () => 'ok');
    await run(paymentRequest());
    const second = await run(paymentRequest());
    equal(second.outcome.status, 'error', 'status');
    equal(signer.calls, 1, 'authorizations');
  });

  await test('a confirmed abort can be retried', async () => {
    const signer = makeSigner(async () => { throw Object.assign(new Error('abort code: 5'), { digest: 'A' }); });
    const run = wrap(signer, async () => 'ok');
    await run(paymentRequest());
    await run(paymentRequest());
    equal(signer.calls, 2, 'authorizations');
  });

  await test('a revoked snapshot stops a resumed settlement', async () => {
    const signer = makeSigner();
    const registry = new IdempotencyRegistry();
    let settlements = 0;
    const failing = async () => { settlements++; throw new Error('timeout'); };
    await wrap(signer, failing, registry)(paymentRequest());
    const resumed = await wrap(signer, failing, registry, 'invoice-1', makePass({ active: false }))(paymentRequest());
    equal(resumed.outcome.status, 'blocked', 'status');
    equal(settlements, 1, 'settlements');
  });

  console.log('\n📋 Application-owned settlement terms');

  // Records what reached the signer and the settlement callback.
  const harness = (extra: Record<string, unknown> = {}) => {
    const signer = makeSigner();
    const settled: any[] = [];
    const registry = new IdempotencyRegistry();
    const run = createWithFireblocks(makePass(), signer, sdkWith(), {
      idempotencyKey: 'invoice-1', registry, resolveSettlement: lookup,
      settle: async (approved: any) => { settled.push(approved); return 'ok'; },
      ...extra,
    } as any);
    return { signer, settled, registry, run };
  };

  for (const field of ['destinationAddress', 'amountUSD']) {
    await test(`a request that supplies ${field} is refused before any on-chain call`, async () => {
      const h = harness();
      const result = await h.run(paymentRequest({ [field]: field === 'amountUSD' ? '999999' : pad('bad') }));
      equal(result.outcome.status, 'error', 'status');
      equal((result.outcome as any).code, 'UNTRUSTED_SETTLEMENT_FIELDS', 'code');
      equal(h.signer.calls, 0, 'authorizations');
      equal(h.settled.length, 0, 'settlements');
    });
  }

  await test('settle receives the looked-up destination and settlement value', async () => {
    const h = harness();
    await h.run(paymentRequest());
    equal(h.settled[0]?.destinationAddress, DESTINATION, 'destination');
    equal(h.settled[0]?.amountUSD, '1.00', 'amountUSD');
  });

  for (const [label, resolveSettlement] of [
    ['has no entry', () => undefined],
    ['has an incomplete entry', () => ({ destinationAddress: '', amountUSD: '1.00' })],
    ['throws', () => { throw new Error('db down'); }],
  ] as const) {
    await test(`a payment whose lookup ${label} is refused before any on-chain call`, async () => {
      const h = harness({ resolveSettlement });
      const result = await h.run(paymentRequest());
      equal((result.outcome as any).code, 'NO_SETTLEMENT_TERMS', 'code');
      equal(h.signer.calls, 0, 'authorizations');
      equal(h.settled.length, 0, 'settlements');
    });
  }

  await test('createWithFireblocks requires a settlement lookup', () => {
    let threw = false;
    try {
      createWithFireblocks(makePass(), makeSigner(), sdkWith(), { idempotencyKey: 'k', settle: async () => 'ok' } as any);
    } catch { threw = true; }
    equal(threw, true, 'threw');
  });

  await test('mutating the request after the call starts does not change the payment', async () => {
    const request = paymentRequest();
    const h = harness({
      resolveSettlement: async (merchant: string, amount: bigint) => {
        const terms = lookup(merchant, amount);
        request.merchant = OTHER_MERCHANT;
        request.amount = 200n;
        return terms;
      },
    });
    await h.run(request);
    equal(h.settled[0]?.merchant, MERCHANT, 'merchant');
    equal(h.settled[0]?.amount, 100n, 'amount');
  });

  await test('changed settlement terms stop a resumed settlement', async () => {
    let destination = DESTINATION;
    const seen: string[] = [];
    const h = harness({
      resolveSettlement: () => ({ destinationAddress: destination, amountUSD: '1.00' }),
      settle: async (approved: any) => { seen.push(approved.destinationAddress); throw new Error('timeout'); },
    });
    await h.run(paymentRequest());
    destination = pad('e');
    const second = await h.run(paymentRequest());
    equal((second.outcome as any).code, 'SETTLEMENT_TERMS_CHANGED', 'code');
    equal(seen.length, 1, 'settlement attempts');
  });

  console.log('\n📋 Screening before authorization');

  const screening = (result: { riskScore: number; isSanctioned: () => boolean }, log: string[]) =>
    new ComplianceEngine({
      providers: [createFireblocksComplianceProvider(async address => {
        log.push(`screen ${address}`);
        return { riskScore: result.riskScore, isSanctioned: result.isSanctioned(), amlFlags: [] };
      })],
    });

  await test('screening runs on the looked-up destination before the signer', async () => {
    const log: string[] = [];
    const signer = makeSigner(async () => { log.push('sign'); return { digest: 'DIGEST' }; });
    await createWithFireblocks(makePass(), signer, sdkWith(), {
      idempotencyKey: 'k', registry: new IdempotencyRegistry(), resolveSettlement: lookup,
      compliance: screening({ riskScore: 0, isSanctioned: () => false }, log),
      settle: async () => 'ok',
    } as any)(paymentRequest());
    equal(log.join(', '), `screen ${DESTINATION}, sign`, 'order');
  });

  for (const [label, riskScore, sanctioned, status] of [
    ['block', 100, true, 'blocked'], ['review', 50, false, 'escalated'],
  ] as const) {
    await test(`a compliance ${label} makes no on-chain call`, async () => {
      const h = harness({ compliance: screening({ riskScore, isSanctioned: () => sanctioned }, []) });
      const result = await h.run(paymentRequest());
      equal(result.outcome.status, status, 'status');
      equal(h.signer.calls, 0, 'authorizations');
      equal(h.settled.length, 0, 'settlements');
      equal(h.registry.get('invoice-1'), undefined, 'recorded intent');
    });
  }

  await test('a resumed settlement is screened again', async () => {
    let sanctioned = false;
    let attempts = 0;
    const h = harness({
      compliance: screening({ riskScore: 0, isSanctioned: () => sanctioned }, []),
      settle: async () => { attempts++; throw new Error('timeout'); },
    });
    await h.run(paymentRequest());
    sanctioned = true;
    const second = await h.run(paymentRequest());
    equal(second.outcome.status, 'blocked', 'status');
    equal(attempts, 1, 'settlement attempts');
    equal(h.signer.calls, 1, 'authorizations');
  });

  await test('the source does not claim to call Fireblocks internal screening APIs', () => {
    const source = readFileSync(`${__dirname}/compliance/ComplianceEngine.ts`, 'utf8');
    equal(/internal[^\n]*screening APIs|Built-in Fireblocks/i.test(source), false, 'claim present');
  });

  await test('the unbound EdgePass.withFireblocks helper is gone', () => {
    equal(typeof (EdgePass as any).withFireblocks, 'undefined', 'type');
  });

  console.log('\n📋 Compliance and identity');

  await test('blocklist wins over allowlist and ignores hex case', async () => {
    const engine = new ComplianceEngine({ blocklist: ['0xABCD'], allowlist: ['0xabcd'] });
    equal((await engine.screen('0xabcd', 1n)).allowed, false, 'allowed');
  });

  await test('a screening outage requires review at any threshold', async () => {
    const engine = new ComplianceEngine({
      escalateThreshold: 60,
      providers: [createChainalysisProvider(async () => { throw new Error('down'); })],
    });
    equal((await engine.screen('0xabcd', 1n)).requiresReview, true, 'requiresReview');
  });

  const jwt = (payload: object) =>
    `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
  const claims = {
    sub: 'u', iss: 'app.dynamicauth.com/env', environment_id: 'env',
    verified_credentials: [{ address: '0x1', chain: 'evm' }],
  };

  await test('a token without an expiry is rejected', async () => {
    let message = '';
    await parseDynamicJWT(jwt(claims), async () => true).catch(e => { message = e.message; });
    equal(message.includes('"exp"'), true, `message "${message}"`);
  });

  await test('a token is rejected when no verifyFn is supplied', async () => {
    const token = jwt({ ...claims, exp: Math.floor(Date.now() / 1000) + 60 });
    let message = '';
    await (parseDynamicJWT as (t: string) => Promise<unknown>)(token).catch(e => { message = e.message; });
    equal(message.includes('verifyFn is required'), true, `message "${message}"`);
  });

  await test('verifyFn receives the raw token', async () => {
    const token = jwt({ ...claims, exp: Math.floor(Date.now() / 1000) + 60 });
    let seen: unknown;
    await parseDynamicJWT(token, (async (_payload: unknown, raw: unknown) => { seen = raw; return true; }) as any);
    equal(seen, token, 'token');
  });

  console.log('\n📋 Chain reads and audit storage');

  const fetchWithType = (type: string) => {
    const sdk = sdkWith();
    (sdk as any).engine.client = {
      getObject: async () => ({
        object: {
          type,
          owner: { $kind: 'Shared', Shared: { initialSharedVersion: '1' } },
          json: {
            budget: '10', spent: '0', auto_threshold: '5', max_per_transaction: '5',
            velocity_cap: '0', velocity_used: '0', window_ms: '0', window_start_ms: '0',
            approved_merchants: [MERCHANT], issuer: pad('1'), agent: pad('2'),
            active: true, created_at_ms: '0', expires_at_ms: '1',
          },
        },
      }),
    };
    return sdk.fetch(pad('123'));
  };

  await test('fetch() accepts the configured package', async () => {
    const pass = await fetchWithType(`${EDGE_PACKAGE_ID.testnet.v2}::edge_pass_v2::EdgePassV2`);
    equal(pass?.version, 'v2', 'version');
  });

  await test('fetch() rejects a look-alike object from another package', async () => {
    let threw = false;
    await fetchWithType(`${pad('bad')}::edge_pass_v2::EdgePassV2`).catch(() => { threw = true; });
    equal(threw, true, 'threw');
  });

  await test('WalrusAudit.write() returns the blob ID from the Walrus client', async () => {
    const audit = new WalrusAudit('testnet');
    (audit as any).walrus = { writeBlob: async () => ({ blobId: 'BLOB', blobObject: {} }) };
    const result = await audit.write([], pad('123'), {} as any);
    equal(result.blobId, 'BLOB', 'blobId');
  });

  console.log(`\n${'─'.repeat(40)}\n  ${passed} passed · ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch(e => {
  console.error('Test runner crashed:', e);
  process.exit(1);
});
