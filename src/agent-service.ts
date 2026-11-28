/**
 * Glue between chain reads, the pure policy engine, the audit log and the
 * agent's single write capability (`requestRelease`). The service receives an
 * `AgentActions` handle, which by construction cannot approve or refund.
 */
import { getAddress } from "viem";
import { evaluate, recordRequest, type AgentEvaluation, type AgentLedger, type PolicyConfig } from "./agent.ts";
import { createAuditRecord, type AuditSink } from "./audit.ts";
import type { AgentActions, EscrowReader, TxResult } from "./escrow-client.ts";

export interface AgentRunInput {
  escrowId: bigint;
  task: unknown;
  evidence: unknown;
  policy: PolicyConfig;
  ledger: AgentLedger;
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
  const evaluation = evaluate({
    task: input.task,
    evidence: input.evidence,
    escrow: onchain.status === "None" ? null : onchain,
    ledger: input.ledger,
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
    return { evaluation, tx: null, ledger: input.ledger };
  }

  try {
    const tx = await deps.agent.requestRelease(input.escrowId, evaluation.evidenceHash);
    deps.audit.append(createAuditRecord({ ...base, txHash: tx.hash, txStatus: "confirmed" }));
    return { evaluation, tx, ledger: recordRequest(input.ledger, evaluation) };
  } catch (error) {
    deps.audit.append(createAuditRecord({ ...base, txHash: null, txStatus: "failed" }));
    throw error;
  }
}
