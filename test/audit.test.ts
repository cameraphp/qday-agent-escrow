import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { AUDIT_SCHEMA, JsonlAuditSink, createAuditRecord, serializeAuditRecord, type AuditInput } from "../src/audit.ts";

const H = (b: string) => `0x${b.repeat(32)}` as `0x${string}`;
const base: AuditInput = {
  action: "AGENT_DECISION",
  decision: "REQUEST_RELEASE",
  reasons: ["ALL_CHECKS_PASSED"],
  policyVersion: "agent-policy/1.0.0",
  chainId: 44005,
  escrowId: "1",
  taskHash: H("aa"),
  evidenceHash: H("bb"),
  txHash: H("cc"),
  txStatus: "confirmed",
  timestamp: new Date("2026-11-28T12:00:00Z"),
};

describe("audit log", () => {
  it("records decision, policy version, hashes, timestamp and tx hash", () => {
    const r = createAuditRecord(base);
    assert.deepEqual(Object.keys(r).sort(), [
      "action",
      "chainId",
      "decision",
      "escrowId",
      "evidenceHash",
      "policyVersion",
      "reasons",
      "schema",
      "taskHash",
      "timestamp",
      "txHash",
      "txStatus",
    ]);
    assert.equal(r.schema, AUDIT_SCHEMA);
    assert.equal(r.timestamp, "2026-11-28T12:00:00.000Z");
  });

  it("drops any field outside the allowlist (no raw evidence or secrets)", () => {
    const leaky = { ...base, rawEvidence: { notes: "customer phone 555-0100" }, privateKey: H("dd") } as AuditInput;
    const line = serializeAuditRecord(createAuditRecord(leaky));
    assert.ok(!line.includes("555-0100"));
    assert.ok(!line.includes("privateKey"));
    assert.ok(!line.includes(H("dd")));
  });

  it("rejects malformed values", () => {
    assert.throws(() => createAuditRecord({ ...base, taskHash: "free text" as `0x${string}` }));
    assert.throws(() => createAuditRecord({ ...base, reasons: ["MADE_UP" as "ALL_CHECKS_PASSED"] }));
    assert.throws(() => createAuditRecord({ ...base, decision: "RELEASE" as "HOLD" }));
    assert.throws(() => createAuditRecord({ ...base, txStatus: "not_sent" }));
    assert.throws(() => createAuditRecord({ ...base, txHash: null }));
  });

  it("rejects a timestamp that is not a real Date", () => {
    // An object with a custom toISOString used to inject arbitrary text.
    const fake = { toISOString: () => "LEAK: raw evidence text" } as unknown as Date;
    assert.throws(() => createAuditRecord({ ...base, timestamp: fake }), /timestamp/);
  });

  it("ignores a Date subclass that forges its own toISOString", () => {
    class Forged extends Date {
      override toISOString(): string {
        return "1999-01-01T00:00:00.000Z";
      }
    }
    const r = createAuditRecord({ ...base, timestamp: new Forged() });
    assert.notEqual(r.timestamp, "1999-01-01T00:00:00.000Z");
    assert.match(r.timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("appends JSON lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "qday-audit-"));
    try {
      const sink = new JsonlAuditSink(join(dir, "sub", "audit.jsonl"));
      sink.append(createAuditRecord(base));
      sink.append(
        createAuditRecord({ ...base, decision: "HOLD", reasons: ["MISSING_EVIDENCE"], evidenceHash: null, txHash: null, txStatus: "not_sent" }),
      );
      const lines = readFileSync(sink.path, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      assert.equal(lines.length, 2);
      assert.equal(lines[1].decision, "HOLD");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
