/** The buyer step must never be skipped by an environment variable on a real chain. */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { terminalConfirm } from "../src/demo-flow.ts";

describe("buyer confirmation", () => {
  const original = process.env.DEMO_AUTO_APPROVE;
  afterEach(() => {
    if (original === undefined) delete process.env.DEMO_AUTO_APPROVE;
    else process.env.DEMO_AUTO_APPROVE = original;
  });

  it("never auto-approves a real-chain run, even with DEMO_AUTO_APPROVE=1", async () => {
    process.env.DEMO_AUTO_APPROVE = "1";
    assert.equal(await terminalConfirm("release?", false), false);
  });

  it("auto-approves a local run when explicitly asked", async () => {
    process.env.DEMO_AUTO_APPROVE = "1";
    assert.equal(await terminalConfirm("release?", true), true);
  });

  it("declines without a terminal and without the opt-in", async () => {
    delete process.env.DEMO_AUTO_APPROVE;
    assert.equal(await terminalConfirm("release?", true), false);
  });
});
