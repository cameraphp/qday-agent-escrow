/**
 * Agent policy engine (pure, deterministic, no I/O, no AI calls).
 *
 * SAFETY PROPERTY: the agent can only ever output `HOLD` or `REQUEST_RELEASE`.
 * There is deliberately no "APPROVE" or "RELEASE" decision in this module.
 * Moving funds requires the buyer to call `approveRelease` on-chain.
 *
 * If an LLM is added later, it may only *propose* an `Evidence` object. That
 * object is untrusted input and goes through exactly the same strict
 * validation below; the LLM is never trusted with authorization.
 */
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { hashCanonical } from "./canonical.ts";

export const POLICY_VERSION = "agent-policy/1.0.0";
export const TASK_SCHEMA = "qday-escrow-task/v1";
export const EVIDENCE_SCHEMA = "qday-escrow-evidence/v1";

/** The complete set of decisions the agent can make. */
export const AGENT_DECISIONS = ["HOLD", "REQUEST_RELEASE"] as const;
export type AgentDecision = (typeof AGENT_DECISIONS)[number];

export const REASON_CODES = [
  "ALL_CHECKS_PASSED",
  "MALFORMED_TASK",
  "MISSING_EVIDENCE",
  "MALFORMED_EVIDENCE",
  "TASK_HASH_MISMATCH",
  "AMOUNT_EXCEEDS_TASK_LIMIT",
  "BUDGET_EXCEEDED",
  "DUPLICATE_TASK",
  "REQUIRED_CHECK_MISSING",
  "REQUIRED_CHECK_FAILED",
  "DEADLINE_PASSED",
  "ESCROW_NOT_FOUND",
  "ESCROW_NOT_AWAITING_REQUEST",
  "ESCROW_MISMATCH",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** Off-chain task specification. Only its hash goes on-chain. */
export interface PaymentTask {
  schema: typeof TASK_SCHEMA;
  taskId: string;
  title: string;
  seller: Address;
  /** tUSD8 base units (6 decimals) as a decimal string, e.g. "25000000" = 25 tUSD8. */
  amount: string;
  /** Unix seconds. */
  deadline: number;
  /** Names of checks that must all be `true` in the evidence. */
  requiredChecks: string[];
}

/** Structured evidence that a task was delivered. Only its hash goes on-chain. */
export interface Evidence {
  schema: typeof EVIDENCE_SCHEMA;
  taskHash: Hex;
  /** keccak256 of the delivered artifact (the artifact itself stays off-chain). */
  deliverableHash: Hex;
  checks: Record<string, boolean>;
  /** Unix seconds. */
  submittedAt: number;
}

export interface PolicyConfig {
  version: string;
  /** Per-task cap in base units. Tasks above it are held. */
  maxAmountPerTask: bigint;
  /** Cap on the sum of all amounts this agent has requested release for. */
  maxTotalRequested: bigint;
}

export type EscrowStatus = "None" | "Funded" | "ReleaseRequested" | "Released" | "Refunded";

/** What the agent observed on-chain for the escrow it is evaluating. */
export interface EscrowSnapshot {
  status: EscrowStatus;
  seller: Address;
  amount: bigint;
  deadline: bigint;
  taskHash: Hex;
}

/** The agent's own memory of what it has already requested. */
export interface AgentLedger {
  requestedTaskHashes: ReadonlySet<Hex>;
  totalRequested: bigint;
}

export interface EvaluationInput {
  /** Untrusted: validated here. */
  task: unknown;
  /** Untrusted: validated here. `null`/`undefined` means no evidence was supplied. */
  evidence: unknown;
  escrow: EscrowSnapshot | null;
  ledger: AgentLedger;
  policy: PolicyConfig;
  /** Unix seconds; injected so evaluation is deterministic. */
  now: number;
}

export interface AgentEvaluation {
  decision: AgentDecision;
  reasons: ReasonCode[];
  policyVersion: string;
  taskHash: Hex | null;
  evidenceHash: Hex | null;
  amount: bigint | null;
}

const MICRO = 1_000_000n;
export const DEFAULT_POLICY: PolicyConfig = {
  version: POLICY_VERSION,
  maxAmountPerTask: 100n * MICRO, // 100 tUSD8
  maxTotalRequested: 250n * MICRO, // 250 tUSD8
};

export function emptyLedger(): AgentLedger {
  return { requestedTaskHashes: new Set(), totalRequested: 0n };
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

export function evaluate(input: EvaluationInput): AgentEvaluation {
  const { policy } = input;
  const hold = (reasons: ReasonCode[], partial: Partial<AgentEvaluation> = {}): AgentEvaluation => ({
    decision: "HOLD",
    reasons,
    policyVersion: policy.version,
    taskHash: null,
    evidenceHash: null,
    amount: null,
    ...partial,
  });

  const task = parseTask(input.task);
  if (!task) return hold(["MALFORMED_TASK"]);
  const taskHash = computeTaskHash(task);
  const amount = BigInt(task.amount);
  const known = { taskHash, amount };

  if (input.evidence === null || input.evidence === undefined) {
    return hold(["MISSING_EVIDENCE"], known);
  }
  // Validate first, then hash the validated object. Hashing the raw input and
  // validating it in a separate pass lets a getter (or any object with side
  // effects) answer differently to each read, so the recorded hash would not
  // describe the evidence the policy actually approved.
  const evidence = parseEvidence(input.evidence);
  if (!evidence) {
    // Malformed input still gets a hash for the audit trail, when it has one.
    return hold(["MALFORMED_EVIDENCE"], { ...known, evidenceHash: safeHash(input.evidence) });
  }
  const evidenceHash = computeEvidenceHash(evidence);

  // From here on everything is well-formed; collect every failing rule so the
  // buyer sees the full picture, not just the first problem.
  const reasons: ReasonCode[] = [
    ...checkBinding(taskHash, evidence),
    ...checkLimits(amount, input.ledger, policy),
    ...checkDuplicate(taskHash, input.ledger),
    ...checkRequiredChecks(task, evidence),
    ...checkDeadline(task, evidence, input.now),
    ...checkEscrow(task, taskHash, amount, input.escrow),
  ];
  if (reasons.length > 0) return hold(reasons, { ...known, evidenceHash });

  return {
    decision: "REQUEST_RELEASE",
    reasons: ["ALL_CHECKS_PASSED"],
    policyVersion: policy.version,
    taskHash,
    evidenceHash,
    amount,
  };
}

/** Returns the ledger after a release request was actually submitted. */
export function recordRequest(ledger: AgentLedger, evaluation: AgentEvaluation): AgentLedger {
  if (evaluation.decision !== "REQUEST_RELEASE" || !evaluation.taskHash || evaluation.amount === null) {
    return ledger;
  }
  return {
    requestedTaskHashes: new Set([...ledger.requestedTaskHashes, evaluation.taskHash]),
    totalRequested: ledger.totalRequested + evaluation.amount,
  };
}

export function computeTaskHash(task: PaymentTask): Hex {
  // Normalise the address so checksum/lowercase variants hash identically.
  return hashCanonical({ ...task, seller: getAddress(task.seller) });
}

export function computeEvidenceHash(evidence: Evidence): Hex {
  return hashCanonical(evidence);
}

// ---------------------------------------------------------------------------
// Rules (each returns the reason codes it fails)
// ---------------------------------------------------------------------------

function checkBinding(taskHash: Hex, evidence: Evidence): ReasonCode[] {
  return evidence.taskHash.toLowerCase() === taskHash.toLowerCase() ? [] : ["TASK_HASH_MISMATCH"];
}

function checkLimits(amount: bigint, ledger: AgentLedger, policy: PolicyConfig): ReasonCode[] {
  if (amount > policy.maxAmountPerTask) return ["AMOUNT_EXCEEDS_TASK_LIMIT"];
  if (ledger.totalRequested + amount > policy.maxTotalRequested) return ["BUDGET_EXCEEDED"];
  return [];
}

function checkDuplicate(taskHash: Hex, ledger: AgentLedger): ReasonCode[] {
  return ledger.requestedTaskHashes.has(taskHash) ? ["DUPLICATE_TASK"] : [];
}

function checkRequiredChecks(task: PaymentTask, evidence: Evidence): ReasonCode[] {
  const reasons = new Set<ReasonCode>();
  for (const name of task.requiredChecks) {
    // Own properties only: a polluted Object.prototype must not satisfy a
    // required check, and a name like "constructor" must read as missing.
    const result = Object.hasOwn(evidence.checks, name) ? evidence.checks[name] : undefined;
    if (result === undefined) reasons.add("REQUIRED_CHECK_MISSING");
    else if (result !== true) reasons.add("REQUIRED_CHECK_FAILED");
  }
  return [...reasons];
}

function checkDeadline(task: PaymentTask, evidence: Evidence, now: number): ReasonCode[] {
  return now > task.deadline || evidence.submittedAt > task.deadline ? ["DEADLINE_PASSED"] : [];
}

function checkEscrow(task: PaymentTask, taskHash: Hex, amount: bigint, escrow: EscrowSnapshot | null): ReasonCode[] {
  if (!escrow || escrow.status === "None") return ["ESCROW_NOT_FOUND"];
  const reasons: ReasonCode[] = [];
  if (escrow.status !== "Funded") reasons.push("ESCROW_NOT_AWAITING_REQUEST");
  const matches =
    escrow.taskHash.toLowerCase() === taskHash.toLowerCase() &&
    escrow.amount === amount &&
    escrow.deadline === BigInt(task.deadline) &&
    getAddress(escrow.seller) === getAddress(task.seller);
  if (!matches) reasons.push("ESCROW_MISMATCH");
  return reasons;
}

// ---------------------------------------------------------------------------
// Strict parsing of untrusted input
// ---------------------------------------------------------------------------

const UINT96_MAX = (1n << 96n) - 1n;
const MAX_TEXT = 200;
const MAX_CHECKS = 32;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ZERO32 = `0x${"0".repeat(64)}`;
const CHECK_NAME = /^[a-z][a-z0-9_]{0,47}$/;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Unknown keys are rejected so nothing can be smuggled in (e.g. "approve": true). */
function hasExactKeys(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(obj);
  return actual.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
}

function isBoundedText(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= MAX_TEXT;
}

function isUnixSeconds(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
}

function isNonZeroHash(v: unknown): v is Hex {
  return typeof v === "string" && HEX32.test(v) && v.toLowerCase() !== ZERO32;
}

const TASK_KEYS = ["schema", "taskId", "title", "seller", "amount", "deadline", "requiredChecks"] as const;

export function parseTask(raw: unknown): PaymentTask | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, TASK_KEYS)) return null;
  const { schema, taskId, title, seller, amount, deadline, requiredChecks } = raw;
  if (schema !== TASK_SCHEMA || !isBoundedText(taskId) || !isBoundedText(title)) return null;
  if (typeof seller !== "string" || !isAddress(seller, { strict: false })) return null;
  if (typeof amount !== "string" || !/^[1-9][0-9]{0,28}$/.test(amount) || BigInt(amount) > UINT96_MAX) return null;
  if (!isUnixSeconds(deadline)) return null;
  if (!Array.isArray(requiredChecks) || requiredChecks.length === 0 || requiredChecks.length > MAX_CHECKS) return null;
  if (!requiredChecks.every((c) => typeof c === "string" && CHECK_NAME.test(c))) return null;
  if (new Set(requiredChecks).size !== requiredChecks.length) return null;
  return { schema, taskId, title, seller: seller as Address, amount, deadline, requiredChecks: requiredChecks as string[] };
}

const EVIDENCE_KEYS = ["schema", "taskHash", "deliverableHash", "checks", "submittedAt"] as const;

export function parseEvidence(raw: unknown): Evidence | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, EVIDENCE_KEYS)) return null;
  const { schema, taskHash, deliverableHash, checks, submittedAt } = raw;
  if (schema !== EVIDENCE_SCHEMA || !isNonZeroHash(taskHash) || !isNonZeroHash(deliverableHash)) return null;
  if (!isUnixSeconds(submittedAt) || !isPlainObject(checks)) return null;
  const entries = Object.entries(checks);
  if (entries.length > MAX_CHECKS) return null;
  // Copy into a null-prototype map so the returned evidence carries no
  // inherited keys, whatever the caller passed in.
  const clean: Record<string, boolean> = Object.create(null) as Record<string, boolean>;
  for (const [key, value] of entries) {
    if (!CHECK_NAME.test(key) || typeof value !== "boolean") return null;
    clean[key] = value;
  }
  return { schema, taskHash, deliverableHash, checks: clean, submittedAt };
}

/** Hash of whatever was submitted, for the audit trail; null if not JSON-encodable. */
function safeHash(value: unknown): Hex | null {
  try {
    return hashCanonical(value);
  } catch {
    return null;
  }
}
