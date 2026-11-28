/**
 * Glue between chain reads, the pure policy engine, the audit log and the
 * agent's single write capability (`requestRelease`). The service receives an
 * `AgentActions` handle, which by construction cannot approve or refund.
 */
import { getAddress, type Address, type Hex } from "viem";
import { evaluate, recordRequest, type AgentEvaluation, type AgentLedger, type PolicyConfig } from "./agent.ts";
import { createAuditRecord, type AuditSink } from "./audit.ts";
import { TransactionRevertedError, type AgentActions, type EscrowReader, type TxResult } from "./escrow-client.ts";

const ZERO32 = `0x${"0".repeat(64)}`;

/**
 * Rebuilds the agent's ledger from the chain instead of trusting caller state,
 * so the cumulative budget and the duplicate check survive across runs.
 *
 * An escrow counts as "requested" when its `evidenceHash` is non-zero: that
 * field is written by `requestRelease`, cleared by `rejectRelease`, and never
 * set otherwise. Linear in `escrowCount`, which is fine for a demo; a
 * production agent would index `ReleaseRequested` events instead.
 */
export async function loadLedgerFromChain(reader: EscrowReader, agent: Address): Promise<AgentLedger> {
  const count = await reader.escrowCount();
  const requestedTaskHashes = new Set<Hex>();
  let totalRequested = 0n;
  for (let id = 1n; id <= count; id++) {
    const e = await reader.getEscrow(id);
    if (e.evidenceHash === ZERO32) continue;
    if (getAddress(e.agent) !== getAddress(agent)) continue;
    requestedTaskHashes.add(e.taskHash);
    totalRequested += e.amount;
  }
  return { requestedTaskHashes, totalRequested };
}

export interface AgentRunInput {
  escrowId: bigint;
  task: unknown;
  evidence: unknown;
  policy: PolicyConfig;
  /**
   * Optional testing seam. Omit it in production and in the demo: the service
   * then rebuilds the ledger from the chain, so a caller cannot reset the
   * cumulative budget by handing in a fresh object.
   */
  ledger?: AgentLedger;
  now: number;
  chainId: number;
}

export interface AgentRunResult {
  evaluation: AgentEvaluation;
  tx: TxResult | null;
  ledger: AgentLedger;
}

export async function runAgent(
  deps: { reader: EscrowReader; agent: AgentActions; audit: AuditSink },
  input: AgentRunInput,
): Promise<AgentRunResult> {
  const onchain = await deps.reader.getEscrow(input.escrowId);
  // Configuration error, not a policy decision: this key is not the escrow's
  // agent. The contract would revert anyway; refuse before signing anything.
  if (onchain.status !== "None" && getAddress(onchain.agent) !== getAddress(deps.agent.account)) {
    throw new Error(`Account ${deps.agent.account} is not the agent of escrow ${input.escrowId}`);
  }
  // Budget and duplicate checks come from the chain unless a test injects one.
  const ledger = input.ledger ?? (await loadLedgerFromChain(deps.reader, deps.agent.account));
  const evaluation = evaluate({
    task: input.task,
    evidence: input.evidence,
    escrow: onchain.status === "None" ? null : onchain,
    ledger,
    policy: input.policy,
    now: input.now,
  });

  const base = {
    action: "AGENT_DECISION" as const,
    decision: evaluation.decision,
    reasons: evaluation.reasons,
    policyVersion: evaluation.policyVersion,
    chainId: input.chainId,
    escrowId: input.escrowId.toString(),
    taskHash: evaluation.taskHash,
    evidenceHash: evaluation.evidenceHash,
  };

  if (evaluation.decision !== "REQUEST_RELEASE" || !evaluation.evidenceHash) {
    deps.audit.append(createAuditRecord({ ...base, txHash: null, txStatus: "not_sent" }));
    return { evaluation, tx: null, ledger };
  }

  try {
    const tx = await deps.agent.requestRelease(input.escrowId, evaluation.evidenceHash);
    deps.audit.append(createAuditRecord({ ...base, txHash: tx.hash, txStatus: "confirmed" }));
    return { evaluation, tx, ledger: recordRequest(ledger, evaluation) };
  } catch (error) {
    // Keep the hash of a transaction that was broadcast and then reverted: the
    // audit trail is useless if the one identifier that matters is dropped.
    const failedHash = error instanceof TransactionRevertedError ? error.hash : null;
    deps.audit.append(createAuditRecord({ ...base, txHash: failedHash, txStatus: "failed" }));
    throw error;
  }
}
