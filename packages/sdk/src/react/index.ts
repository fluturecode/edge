import { useState, useEffect, useCallback, useMemo } from 'react';
import { Transaction } from '@mysten/sui/transactions';
import { EdgePass } from '../core/EdgePass';
import {
  EdgePassObject,
  TransactionRequest,
  TransactionOutcome,
  SimulationResult,
  BudgetStatus,
  Network,
  isV2,
} from '../utils/types';

export interface UseEdgePassConfig {
  passId:        string;
  network:       Network;
  enokiApiKey?:  string;
  signer?:       { signAndExecute: (tx: Transaction) => Promise<{ digest: string }> };
  autoRefresh?:  boolean;
  pollInterval?: number;
}

export interface UseEdgePassResult {
  pass:         EdgePassObject | null;
  loading:      boolean;
  error:        Error | null;
  execute:      (request: TransactionRequest) => Promise<TransactionOutcome>;
  simulate:     (requests: TransactionRequest[]) => SimulationResult | null;
  budgetStatus: BudgetStatus | null;
  refresh:      () => Promise<void>;
  sdk:          EdgePass;
}

export function useEdgePass({
  passId,
  network,
  enokiApiKey,
  signer,
  autoRefresh = true,
  pollInterval = 0,
}: UseEdgePassConfig): UseEdgePassResult {

  const [pass, setPass] = useState<EdgePassObject | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  const sdk = useMemo(() => new EdgePass({ network, enokiApiKey }), [network, enokiApiKey]);

  const refresh = useCallback(async () => {
    if (!passId) return;
    try {
      setError(null);
      const fetched = await sdk.fetch(passId);
      setPass(fetched);
    } catch (e) {
      setError(e instanceof Error ? e : new Error(String(e)));
    }
  }, [passId, sdk]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    sdk.fetch(passId)
      .then(fetched => { if (!cancelled) { setPass(fetched); setError(null); } })
      .catch(e => { if (!cancelled) setError(e instanceof Error ? e : new Error(String(e))); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [passId, sdk]);

  useEffect(() => {
    if (!pollInterval || pollInterval <= 0) return;
    const interval = setInterval(refresh, pollInterval);
    return () => clearInterval(interval);
  }, [refresh, pollInterval]);

  const execute = useCallback(async (request: TransactionRequest): Promise<TransactionOutcome> => {
    if (!pass) throw new Error('EdgePass not loaded');
    if (!signer) throw new Error('No signer provided');
    if (!isV2(pass)) throw new Error('EdgePass v1 is read-only — fetch, inspect, and revoke only. Execution requires a v2 pass.');
    const outcome = await sdk.execute(pass, request, signer);
    // An error can still have consumed budget, so refresh then too.
    if ((outcome.status === 'approved' || outcome.status === 'error') && autoRefresh) await refresh();
    return outcome;
  }, [pass, signer, autoRefresh, refresh, sdk]);

  const simulate = useCallback((requests: TransactionRequest[]): SimulationResult | null => {
    if (!pass || !isV2(pass)) return null;
    return sdk.simulate(pass, requests);
  }, [pass, sdk]);

  const budgetStatus = pass ? sdk.budgetStatus(pass) : null;

  return { pass, loading, error, execute, simulate, budgetStatus, refresh, sdk };
}

export function useBudgetStatus(config: UseEdgePassConfig): BudgetStatus | null {
  const { budgetStatus } = useEdgePass(config);
  return budgetStatus;
}

export function useSimulate(
  config: UseEdgePassConfig,
  requests: TransactionRequest[]
): SimulationResult | null {
  const { simulate } = useEdgePass(config);
  return simulate(requests);
}