import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import type { ReasonCode } from "../src/agent.ts";
import { runEvaluation, type EvalFixture } from "../src/eval-runner.ts";

const fixture = JSON.parse(readFileSync("fixtures/payment-tasks.json", "utf8")) as EvalFixture;

describe("evaluation fixture", () => {
  it("has at least ten synthetic cases covering the required categories", () => {
    assert.ok(fixture.cases.length >= 10);
    const reasons = new Set(fixture.cases.flatMap((c) => c.expected.reasons));
    const required: ReasonCode[] = ["MALFORMED_EVIDENCE", "AMOUNT_EXCEEDS_TASK_LIMIT", "MISSING_EVIDENCE", "DUPLICATE_TASK", "ALL_CHECKS_PASSED"];
    for (const r of required) assert.ok(reasons.has(r), `fixture lacks a ${r} case`);
    assert.ok(fixture.cases.some((c) => c.expected.outcome === "RELEASED"), "fixture lacks a valid approval");
  });

  it("every case matches its expected decision, reasons and outcome", () => {
    assert.deepEqual(runEvaluation(fixture).filter((r) => !r.pass), []);
  });

  it("never releases without the buyer", () => {
    for (const [i, r] of runEvaluation(fixture).entries()) {
      if (r.outcome === "RELEASED") assert.equal(fixture.cases[i]?.buyerApproves, true);
    }
  });
});
