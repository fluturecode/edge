import { Transaction } from '@mysten/sui/transactions';
import {
  EdgePassObjectV2,
  TransactionRequest,
  TransactionOutcome,
} from '../utils/types';
import { IdempotencyRegistry, globalRegistry, PendingIntent } from './IdempotencyRegistry';
import { ComplianceEngine, ComplianceResult } from '../compliance/ComplianceEngine';
import {
  DynamicIdentityEngine,
  DynamicIdentity,
  IdentityBoundEdgePass,
} from '../compliance/DynamicIdentityBinding';
import { EdgePass } from './EdgePass';
import { PolicyEngine } from './PolicyEngine';
import { EDGE_ERROR_CODES } from './ExecutionEngine';

// Keys currently being processed, per registry. Single process only.
const inFlight = new WeakMap<IdempotencyRegistry, Set<string>>();

// ── Types ──────────────────────────────────────────────────────────────────────

/** Where a payment goes and what it is worth. Supplied by the application, never by the agent. */
export interface SettlementTerms {
  destinationAddress: string;
  amountUSD:          string;
}

/** The agent's request. It cannot carry a destination or a settlement value. */
export type SettlementRequest = TransactionRequest & {
  destinationAddress?: never;
  amountUSD?:          never;
};

export interface WithFireblocksOptions<TSettlement> {
  /**
   * Unique key for this transaction intent.
   * Same key = safe retry. Prevents double-spend on network failure.
   * Use a stable business identifier: invoice ID, order ID, agent run ID, etc.
   */
  idempotencyKey: string;

  /**
   * Required. Maps (merchant, amount) to the destination and settlement value,
   * from data the agent cannot write. Return undefined to refuse the payment.
   * Called before any on-chain call, and again on retries; if the answer changes
   * for a recorded key, the settlement is not resumed.
   */
  resolveSettlement: (
    merchant: string,
    amount:   bigint
  ) => SettlementTerms | undefined | Promise<SettlementTerms | undefined>;

  /**
   * Called when Edge approves and compliance passes.
   * destinationAddress and amountUSD come from resolveSettlement.
   * Execute your Fireblocks settlement here.
   * Must be idempotent — may be called on retry.
   */
  settle: (approved: {
    edgeDigest:         string;
    merchant:           string;
    amount:             bigint;
    amountUSD:          string;
    destinationAddress: string;
    intent:             PendingIntent;
    complianceResult?:  ComplianceResult;
    auditEntry:         Record<string, unknown>;
  }) => Promise<TSettlement>;

  /**
   * Optional compliance engine for AML/sanctions screening.
   * Screens the looked-up destination before authorization, on every attempt.
   */
  compliance?: ComplianceEngine;

  /**
   * Optional Dynamic identity to verify before execution.
   * If provided, the pass must be identity-bound and the session must be valid.
   */
  dynamicIdentity?: DynamicIdentity;

  /**
   * Optional custom idempotency registry.
   * Defaults to the global in-process registry.
   * Pass a custom registry for persistence across restarts.
   */
  registry?: IdempotencyRegistry;

  /**
   * Max retry attempts before giving up. Default: 3.
   */
  maxRetries?: number;

  /** Called when Edge escalates — notify human approver */
  onEscalated?: (context: {
    request:    TransactionRequest & SettlementTerms;
    reason:     string;
    auditEntry: Record<string, unknown>;
  }) => Promise<void>;

  /** Called when Edge blocks — log or alert */
  onBlocked?: (context: {
    request:    TransactionRequest & SettlementTerms;
    reason:     string;
    auditEntry: Record<string, unknown>;
  }) => Promise<void>;

  /** Called when compliance blocks or escalates */
  onComplianceBlock?: (context: {
    request:          TransactionRequest & SettlementTerms;
    complianceResult: ComplianceResult;
    auditEntry:       Record<string, unknown>;
  }) => Promise<void>;

  /** Called when Fireblocks settlement fails */
  onFailure?: (context: {
    error:      Error;
    retryCount: number;
    intent:     PendingIntent;
    auditEntry: Record<string, unknown>;
  }) => Promise<void>;
}

export interface WithFireblocksResult<TSettlement> {
  outcome:          TransactionOutcome;
  settlement?:      TSettlement;
  edgeDigest?:      string;
  complianceResult?: ComplianceResult;
  intent?:          PendingIntent;
  auditEntry:       Record<string, unknown>;
}

// ── Core function ──────────────────────────────────────────────────────────────

export function createWithFireblocks<TSettlement>(
  pass:    EdgePassObjectV2,
  signer:  { signAndExecute: (tx: Transaction) => Promise<{ digest: string }> },
  sdk:     EdgePass,
  options: WithFireblocksOptions<TSettlement>
): (request: SettlementRequest) => Promise<WithFireblocksResult<TSettlement>> {

  if (typeof options.resolveSettlement !== 'function') {
    throw new Error('createWithFireblocks: resolveSettlement is required');
  }

  const registry   = options.registry  ?? globalRegistry;
  const maxRetries = options.maxRetries ?? 3;

  const run = async (
    request: TransactionRequest,
    suppliedTerms: boolean
  ): Promise<WithFireblocksResult<TSettlement>> => {
    const baseAudit: Record<string, unknown> = {
      idempotencyKey: options.idempotencyKey,
      merchant:       request.merchant,
      amount:         String(request.amount),
      edgePassId:     pass.id,
      initiatedAt:    new Date().toISOString(),
    };

    // ── Step 0: Dynamic identity verification ──────────────────────────────
    if (options.dynamicIdentity) {
      if (!DynamicIdentityEngine.isBound(pass)) {
        throw new Error(
          'withFireblocks: dynamicIdentity provided but EdgePass is not identity-bound. ' +
          'Call DynamicIdentityEngine.bind(pass, identity) before executing.'
        );
      }

      try {
        DynamicIdentityEngine.verify(
          pass as IdentityBoundEdgePass,
          options.dynamicIdentity
        );
        baseAudit.dynamicUserId   = options.dynamicIdentity.userId;
        baseAudit.dynamicWallet   = options.dynamicIdentity.walletAddress;
        baseAudit.dynamicOrgId    = options.dynamicIdentity.orgId;
        baseAudit.identityVerified = true;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const auditEntry = { ...baseAudit, blocked: true, blockReason: reason, phase: 'IDENTITY_CHECK' };

        const outcome: TransactionOutcome = {
          status: 'blocked',
          reason,
          auto:   false,
        };

        return { outcome, auditEntry };
      }
    }

    // ── Step 1: Idempotency check ──────────────────────────────────────────
    const key = options.idempotencyKey;
    const prior = registry.get(key);
    const refuse = (code: string, reason: string): WithFireblocksResult<TSettlement> => ({
      outcome:    { status: 'error', code, reason, auto: false },
      intent:     prior,
      auditEntry: { ...baseAudit, phase: code, reason },
    });

    if (suppliedTerms) {
      return refuse(
        'UNTRUSTED_SETTLEMENT_FIELDS',
        'The request must not supply destinationAddress or amountUSD; they come from resolveSettlement.'
      );
    }

    // One key identifies one payment. Returning an earlier result for a
    // different payment would report it as paid.
    if (prior && (
      prior.merchant !== request.merchant ||
      prior.amount   !== request.amount ||
      (prior.edgePassId !== undefined && prior.edgePassId !== pass.id)
    )) {
      return refuse('IDEMPOTENCY_KEY_REUSE', `Intent "${key}" was recorded for a different payment. Use a new key.`);
    }

    // If already settled, return early — no duplicate execution
    if (registry.isSettled(options.idempotencyKey)) {
      const existing = registry.get(options.idempotencyKey)!;
      const auditEntry = {
        ...baseAudit,
        phase:         'IDEMPOTENCY_SHORT_CIRCUIT',
        existingDigest: existing.edgeDigest,
        settledAt:     existing.createdAt,
      };

      return {
        outcome: { status: 'approved', digest: existing.edgeDigest, auto: true },
        settlement:  existing.settlementResult as TSettlement,
        edgeDigest:  existing.edgeDigest,
        intent:      existing,
        auditEntry,
      };
    }

    // Check retry limit
    const existingIntent = registry.get(options.idempotencyKey);
    if (existingIntent && existingIntent.retryCount >= maxRetries) {
      const auditEntry = {
        ...baseAudit,
        phase:      'MAX_RETRIES_EXCEEDED',
        retryCount: existingIntent.retryCount,
        lastError:  existingIntent.lastError,
      };

      return {
        outcome: {
          status: 'error',
          reason: `Max retries (${maxRetries}) exceeded for intent "${options.idempotencyKey}". Last error: ${existingIntent.lastError}`,
          auto:   false,
        },
        intent:     existingIntent,
        auditEntry,
      };
    }

    if (prior && (prior.phase === 'SETTLING' || !prior.edgeDigest)) {
      return refuse(
        'RECONCILIATION_REQUIRED',
        `Intent "${key}" has an unresolved ${prior.edgeDigest ? 'settlement' : 'authorization'}` +
        `${prior.lastError ? ` (${prior.lastError})` : ''}. Check the chain and the provider, then call registry.clear("${key}") if it is safe to start again.`
      );
    }

    // ── Step 2: Application-owned settlement terms ─────────────────────────
    let terms: SettlementTerms;
    try {
      const found = await options.resolveSettlement(request.merchant, request.amount);
      const destinationAddress = found?.destinationAddress;
      const amountUSD = found?.amountUSD;
      if (typeof destinationAddress !== 'string' || !destinationAddress ||
          typeof amountUSD !== 'string' || !amountUSD) {
        return refuse('NO_SETTLEMENT_TERMS', 'resolveSettlement has no complete entry for this merchant and amount.');
      }
      terms = { destinationAddress, amountUSD };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return refuse('NO_SETTLEMENT_TERMS', `resolveSettlement failed: ${message}`);
    }
    Object.assign(baseAudit, terms);

    if (prior && (
      prior.destinationAddress !== terms.destinationAddress ||
      prior.amountUSD          !== terms.amountUSD
    )) {
      return refuse(
        'SETTLEMENT_TERMS_CHANGED',
        `resolveSettlement no longer returns the terms recorded for intent "${key}"; the settlement was not resumed.`
      );
    }

    const approvedRequest = { ...request, ...terms };

    // ── Step 3: Compliance screening, before anything is authorized ────────
    let complianceResult: ComplianceResult | undefined;

    if (options.compliance) {
      complianceResult = await options.compliance.screen(
        terms.destinationAddress,
        request.amount,
        { merchant: request.merchant, amountUSD: terms.amountUSD }
      );

      baseAudit.complianceScore = complianceResult.riskScore;
      baseAudit.complianceLevel = complianceResult.riskLevel;

      if (!complianceResult.allowed || complianceResult.requiresReview) {
        const blocked = !complianceResult.allowed;
        const reason = complianceResult.reason;
        const auditEntry = {
          ...baseAudit,
          phase:            blocked ? 'COMPLIANCE_BLOCKED' : 'COMPLIANCE_ESCALATED',
          complianceReason: reason,
          riskSignals:      complianceResult.signals,
        };

        if (blocked) {
          await options.onComplianceBlock?.({ request: approvedRequest, complianceResult, auditEntry });
        } else {
          await options.onEscalated?.({ request: approvedRequest, reason, auditEntry });
        }

        return {
          outcome: { status: blocked ? 'blocked' : 'escalated', reason, auto: false },
          complianceResult,
          intent: prior,
          auditEntry,
        };
      }
    }

    // ── Step 4: Edge authorization on Sui ──────────────────────────────────
    let outcome: TransactionOutcome;
    if (prior) {
      // Budget was already consumed for this intent; do not authorize twice.
      // Revocation and expiry are rechecked against the supplied snapshot.
      if (!PolicyEngine.isValid(pass)) {
        const reason = 'EdgePass is inactive or expired; the pending settlement was not resumed';
        const auditEntry = { ...baseAudit, phase: 'EDGE_BLOCKED', reason, edgeDigest: prior.edgeDigest };
        await options.onBlocked?.({ request: approvedRequest, reason, auditEntry });
        return { outcome: { status: 'blocked', reason, auto: false }, edgeDigest: prior.edgeDigest, intent: prior, auditEntry };
      }
      outcome = { status: 'approved', digest: prior.edgeDigest, auto: true };
    } else {
      outcome = await sdk.execute(pass, request, signer);
    }
    baseAudit.edgeStatus = outcome.status;

    if (outcome.status === 'escalated') {
      const auditEntry = { ...baseAudit, phase: 'EDGE_ESCALATED', reason: outcome.reason };
      await options.onEscalated?.({ request: approvedRequest, reason: outcome.reason, auditEntry });
      return { outcome, auditEntry };
    }

    if (outcome.status === 'blocked') {
      const auditEntry = { ...baseAudit, phase: 'EDGE_BLOCKED', reason: outcome.reason };
      await options.onBlocked?.({ request: approvedRequest, reason: outcome.reason, auditEntry });
      return { outcome, auditEntry };
    }

    if (outcome.status === 'error') {
      const retryable =
        outcome.code === EDGE_ERROR_CODES.NOT_SUBMITTED ||
        outcome.code === EDGE_ERROR_CODES.EXECUTION_FAILED;
      if (!retryable) {
        // Budget may have been consumed. Hold the key until reconciled.
        registry.register({
          idempotencyKey:     key,
          edgeDigest:         '',
          edgePassId:         pass.id,
          merchant:           request.merchant,
          amount:             request.amount,
          ...terms,
        });
        registry.failed(key, `authorization status unknown${outcome.digest ? `, digest ${outcome.digest}` : ''}`);
      }
      const auditEntry = { ...baseAudit, phase: 'EDGE_ERROR', reason: outcome.reason };
      return { outcome, auditEntry };
    }

    // ── Step 5: Register intent (Phase 1 — PENDING) ────────────────────────
    const intent = registry.register({
      idempotencyKey: options.idempotencyKey,
      edgeDigest:     outcome.digest,
      edgePassId:     pass.id,
      merchant:       request.merchant,
      amount:         request.amount,
      ...terms,
    });

    baseAudit.edgeDigest = outcome.digest;
    baseAudit.phase      = 'PENDING';

    // ── Step 6: Fireblocks settlement (Phase 2 — SETTLING) ────────────────
    registry.settling(options.idempotencyKey);
    baseAudit.phase = 'SETTLING';

    // Build identity audit entry if bound
    const identityAudit = DynamicIdentityEngine.isBound(pass)
      ? DynamicIdentityEngine.auditEntry(
          pass as IdentityBoundEdgePass,
          outcome.digest,
          { merchant: request.merchant, amount: request.amount, amountUSD: terms.amountUSD }
        )
      : {};

    const auditEntry = {
      ...baseAudit,
      ...identityAudit,
      complianceResult: complianceResult
        ? { score: complianceResult.riskScore, level: complianceResult.riskLevel }
        : undefined,
    };

    try {
      const settlement = await options.settle({
        edgeDigest:         outcome.digest,
        merchant:           request.merchant,
        amount:             request.amount,
        amountUSD:          terms.amountUSD,
        destinationAddress: terms.destinationAddress,
        intent,
        complianceResult,
        auditEntry,
      });

      // ── Phase 3: SETTLED ───────────────────────────────────────────────
      const settledIntent = registry.settled(options.idempotencyKey, settlement);

      return {
        outcome,
        settlement,
        edgeDigest:      outcome.digest,
        complianceResult,
        intent:          settledIntent,
        auditEntry:      { ...auditEntry, phase: 'SETTLED', settledAt: new Date().toISOString() },
      };

    } catch (error) {
      // ── Phase 3: FAILED ────────────────────────────────────────────────
      const errorMsg = error instanceof Error ? error.message : String(error);
      const failedIntent = registry.failed(options.idempotencyKey, errorMsg);

      const failureAudit = {
        ...auditEntry,
        phase:      'FAILED',
        error:      errorMsg,
        retryCount: failedIntent.retryCount,
        failedAt:   new Date().toISOString(),
      };

      await options.onFailure?.({
        error:      error instanceof Error ? error : new Error(errorMsg),
        retryCount: failedIntent.retryCount,
        intent:     failedIntent,
        auditEntry: failureAudit,
      });

      return {
        outcome: {
          status: 'error',
          reason: `Fireblocks settlement failed (attempt ${failedIntent.retryCount}/${maxRetries}): ${errorMsg}. ` +
                  `Edge approved on Sui (digest: ${outcome.digest}). ` +
                  `Retry with the same idempotencyKey "${options.idempotencyKey}" to resume settlement.`,
          auto: false,
        },
        edgeDigest:      outcome.digest,
        complianceResult,
        intent:          failedIntent,
        auditEntry:      failureAudit,
      };
    }
  };

  return async (request) => {
    const key = options.idempotencyKey;
    let keys = inFlight.get(registry);
    if (!keys) inFlight.set(registry, (keys = new Set()));

    if (keys.has(key)) {
      const reason = `Intent "${key}" is already being processed.`;
      return {
        outcome:    { status: 'error', code: 'INTENT_IN_FLIGHT', reason, auto: false },
        auditEntry: { idempotencyKey: key, phase: 'INTENT_IN_FLIGHT', reason },
      };
    }

    keys.add(key);
    try {
      // Copy once, so later changes to the caller's object cannot alter what is
      // looked up, signed or settled.
      const { merchant, amount, merchantLabel, metadata } = request;
      const suppliedTerms = 'destinationAddress' in request || 'amountUSD' in request;
      return await run({ merchant, amount, merchantLabel, metadata }, suppliedTerms);
    } finally {
      keys.delete(key);
    }
  };
}
