/**
 * Append-only audit log (JSON Lines). One record per agent decision or buyer
 * action.
 *
 * Privacy rule: records contain hashes, codes and public tx hashes only. No
 * raw task text, raw evidence, prompts, addresses-with-context, keys or RPC
 * credentials. `createAuditRecord` copies an explicit allowlist of fields and
 * validates each one, so passing a larger object cannot leak extra data.
 */
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Hex } from "viem";
import { AGENT_DECISIONS, REASON_CODES, type AgentDecision, type ReasonCode } from "./agent.ts";

export const AUDIT_SCHEMA = "qday-escrow-audit/v1";

export type AuditAction = "AGENT_DECISION" | "BUYER_APPROVAL" | "BUYER_REJECTION" | "BUYER_REFUND";
export type AuditDecision = AgentDecision | "BUYER_APPROVED" | "BUYER_DECLINED" | "BUYER_REJECTED" | "REFUNDED";
export type TxStatus = "not_sent" | "confirmed" | "failed";

export interface AuditRecord {
  schema: typeof AUDIT_SCHEMA;
  /** ISO-8601 UTC. */
  timestamp: string;
  action: AuditAction;
  decision: AuditDecision;
  reasons: ReasonCode[];
  policyVersion: string;
  chainId: number | null;
  escrowId: string | null;
  taskHash: Hex | null;
  evidenceHash: Hex | null;
  txHash: Hex | null;
  txStatus: TxStatus;
}

export type AuditInput = Omit<AuditRecord, "schema" | "timestamp"> & { timestamp?: Date };

const HASH32 = /^0x[0-9a-fA-F]{64}$/;
const DECISIONS: readonly string[] = [...AGENT_DECISIONS, "BUYER_APPROVED", "BUYER_DECLINED", "BUYER_REJECTED", "REFUNDED"];
const ACTIONS: readonly string[] = ["AGENT_DECISION", "BUYER_APPROVAL", "BUYER_REJECTION", "BUYER_REFUND"];
const TX_STATUSES: readonly string[] = ["not_sent", "confirmed", "failed"];

export function createAuditRecord(input: AuditInput): AuditRecord {
  // A real Date only. An object with a custom `toISOString` could otherwise
  // inject arbitrary text (for example raw evidence) into the log.
  const at = input.timestamp ?? new Date();
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) {
    throw new TypeError("Invalid audit record field: timestamp");
  }
  const record: AuditRecord = {
    schema: AUDIT_SCHEMA,
    // Call the prototype method directly: a Date subclass (or an own property
    // on a real Date) must not be able to forge a different timestamp.
    timestamp: Date.prototype.toISOString.call(at),
    action: input.action,
    decision: input.decision,
    reasons: [...input.reasons],
    policyVersion: input.policyVersion,
    chainId: input.chainId,
    escrowId: input.escrowId,
    taskHash: input.taskHash,
    evidenceHash: input.evidenceHash,
    txHash: input.txHash,
    txStatus: input.txStatus,
  };
  validate(record);
  return record;
}

function validate(r: AuditRecord): void {
  const fail = (field: string): never => {
    throw new TypeError(`Invalid audit record field: ${field}`);
  };
  if (!ACTIONS.includes(r.action)) fail("action");
  if (!DECISIONS.includes(r.decision)) fail("decision");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(r.timestamp)) fail("timestamp");
  if (!r.reasons.every((c) => (REASON_CODES as readonly string[]).includes(c))) fail("reasons");
  if (!/^[\w./-]{1,64}$/.test(r.policyVersion)) fail("policyVersion");
  if (r.chainId !== null && !Number.isSafeInteger(r.chainId)) fail("chainId");
  if (r.escrowId !== null && !/^[0-9]{1,78}$/.test(r.escrowId)) fail("escrowId");
  for (const key of ["taskHash", "evidenceHash", "txHash"] as const) {
    const v = r[key];
    if (v !== null && !HASH32.test(v)) fail(key);
  }
  if (!TX_STATUSES.includes(r.txStatus)) fail("txStatus");
  // "not_sent" never has a hash, "confirmed" always does, "failed" may or may not.
  if (r.txStatus === "not_sent" && r.txHash !== null) fail("txHash");
  if (r.txStatus === "confirmed" && r.txHash === null) fail("txHash");
}

export function serializeAuditRecord(record: AuditRecord): string {
  return JSON.stringify(record);
}

export interface AuditSink {
  append(record: AuditRecord): void;
}

export class MemoryAuditSink implements AuditSink {
  readonly records: AuditRecord[] = [];
  append(record: AuditRecord): void {
    this.records.push(record);
  }
}

export class JsonlAuditSink implements AuditSink {
  readonly path: string;
  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
  }
  append(record: AuditRecord): void {
    appendFileSync(this.path, serializeAuditRecord(record) + "\n", "utf8");
  }
}
