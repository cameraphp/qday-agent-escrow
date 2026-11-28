/**
 * Runs the synthetic evaluation fixture through the policy engine and a
 * simulated buyer step. Pure and offline: no chain, no network, no AI.
 */
import { getAddress, type Hex } from "viem";
import {
  computeTaskHash,
  emptyLedger,
  evaluate,
  parseTask,
  recordRequest,
  type AgentDecision,
  type EscrowSnapshot,
  type EscrowStatus,
  type PolicyConfig,
  type ReasonCode,
} from "./agent.ts";

export type Outcome = "RELEASED" | "AWAITING_BUYER" | "HELD";

export interface EvalCase {
  id: string;
  description: string;
  task: unknown;
  evidence: unknown;
  escrow: "matching" | null | { status?: EscrowStatus; amount?: string };
  buyerApproves: boolean;
  expected: { decision: AgentDecision; reasons: ReasonCode[]; outcome: Outcome };
}

export interface EvalFixture {
  schema: "qday-escrow-eval/v1";
  evaluationTime: number;
  policy: { version: string; maxAmountPerTask: string; maxTotalRequested: string };
  cases: EvalCase[];
}

export interface EvalResult {
  id: string;
  decision: AgentDecision;
  reasons: ReasonCode[];
  outcome: Outcome;
  taskHash: Hex | null;
  evidenceHash: Hex | null;
  pass: boolean;
}

export const TASK_HASH_PLACEHOLDER = "$TASK_HASH";

export function runEvaluation(fixture: EvalFixture): EvalResult[] {
  const policy: PolicyConfig = {
    version: fixture.policy.version,
    maxAmountPerTask: BigInt(fixture.policy.maxAmountPerTask),
    maxTotalRequested: BigInt(fixture.policy.maxTotalRequested),
  };
  let ledger = emptyLedger();
  const results: EvalResult[] = [];

  for (const c of fixture.cases) {
    const task = parseTask(c.task);
    const taskHash = task ? computeTaskHash(task) : null;
    const evaluation = evaluate({
      task: c.task,
      evidence: substituteTaskHash(c.evidence, taskHash),
      escrow: task && taskHash ? snapshotFor(c.escrow, task.seller, task.amount, task.deadline, taskHash) : null,
      ledger,
      policy,
      now: fixture.evaluationTime,
    });
    ledger = recordRequest(ledger, evaluation);

    // Simulated buyer: funds move only if the agent requested AND the buyer approved.
    const outcome: Outcome =
      evaluation.decision !== "REQUEST_RELEASE" ? "HELD" : c.buyerApproves ? "RELEASED" : "AWAITING_BUYER";

    const pass =
      evaluation.decision === c.expected.decision &&
      outcome === c.expected.outcome &&
      sameSet(evaluation.reasons, c.expected.reasons);
    results.push({ id: c.id, decision: evaluation.decision, reasons: evaluation.reasons, outcome, taskHash: evaluation.taskHash, evidenceHash: evaluation.evidenceHash, pass });
  }
  return results;
}

function substituteTaskHash(evidence: unknown, taskHash: Hex | null): unknown {
  if (typeof evidence !== "object" || evidence === null || Array.isArray(evidence)) return evidence;
  const e = evidence as Record<string, unknown>;
  return e.taskHash === TASK_HASH_PLACEHOLDER && taskHash ? { ...e, taskHash } : evidence;
}

function snapshotFor(
  spec: EvalCase["escrow"],
  seller: string,
  amount: string,
  deadline: number,
  taskHash: Hex,
): EscrowSnapshot | null {
  if (spec === null) return null;
  const overrides = spec === "matching" ? {} : spec;
  return {
    status: overrides.status ?? "Funded",
    seller: getAddress(seller),
    amount: BigInt(overrides.amount ?? amount),
    deadline: BigInt(deadline),
    taskHash,
  };
}

function sameSet<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}
