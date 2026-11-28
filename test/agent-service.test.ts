/**
 * Integration: typed viem client + policy engine + audit log, on a local
 * Hardhat chain with a LOCAL MOCK token.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_POLICY, EVIDENCE_SCHEMA, TASK_SCHEMA, computeEvidenceHash, computeTaskHash, emptyLedger, type Evidence, type PaymentTask } from "../src/agent.ts";
import { loadLedgerFromChain, runAgent } from "../src/agent-service.ts";
import { MemoryAuditSink } from "../src/audit.ts";
import { LOCAL_HARDHAT_CHAIN_ID, WrongChainError } from "../src/config.ts";
import { TransactionRevertedError, createAgentActions, createBuyerActions, createEscrowReader, type EscrowTarget } from "../src/escrow-client.ts";
import { MICRO, deployFixture, hashOf } from "./helpers.ts";

async function setup(amount = 25n * MICRO) {
  const f = await deployFixture();
  const target: EscrowTarget = {
    publicClient: f.publicClient,
    escrowAddress: f.escrow.address,
    expectedChainId: LOCAL_HARDHAT_CHAIN_ID,
  };
  const reader = createEscrowReader(target);
  const buyer = createBuyerActions(target, f.buyer);
  const agent = createAgentActions(target, f.agent);

  const task: PaymentTask = {
    schema: TASK_SCHEMA,
    taskId: "svc-1",
    title: "Integration task (synthetic)",
    seller: f.seller.account.address,
    amount: amount.toString(),
    deadline: Number((await f.now()) + 3_600n),
    requiredChecks: ["deliverable_present", "tests_passed"],
  };
  const taskHash = computeTaskHash(task);
  const evidence: Evidence = {
    schema: EVIDENCE_SCHEMA,
    taskHash,
    deliverableHash: hashOf("deliverable"),
    checks: { deliverable_present: true, tests_passed: true },
    submittedAt: Number(await f.now()),
  };
  await buyer.approveToken(amount);
  const created = await buyer.createEscrow({ seller: task.seller, agent: agent.account, amount, deadline: BigInt(task.deadline), taskHash });
  return { f, target, reader, buyer, agent, task, evidence, escrowId: created.escrowId };
}

describe("escrow client", () => {
  it("reads back the escrow it created, with the id taken from the event", async () => {
    const s = await setup();
    assert.equal(s.escrowId, 1n);
    const e = await s.reader.getEscrow(s.escrowId);
    assert.equal(e.status, "Funded");
    assert.equal(e.amount, 25n * MICRO);
    assert.equal(e.taskHash, computeTaskHash(s.task));
  });

  it("refuses to sign when the chain ID does not match", async () => {
    const s = await setup();
    const wrong = createAgentActions({ ...s.target, expectedChainId: 44005 }, s.f.agent);
    await assert.rejects(wrong.requestRelease(s.escrowId, hashOf("e")), WrongChainError);
    assert.equal((await s.reader.getEscrow(s.escrowId)).status, "Funded");
  });

  it("gives the agent a handle that can only request a release", async () => {
    const s = await setup();
    assert.deepEqual(Object.keys(s.agent).sort(), ["account", "requestRelease"]);
  });
});

describe("agent service", () => {
  it("requests release on valid evidence; funds move only after buyer approval", async () => {
    const s = await setup();
    const audit = new MemoryAuditSink();
    const run = await runAgent(
      { reader: s.reader, agent: s.agent, audit },
      { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, ledger: emptyLedger(), now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
    );
    assert.equal(run.evaluation.decision, "REQUEST_RELEASE");
    assert.ok(run.tx);
    const evidenceHash = computeEvidenceHash(s.evidence);
    assert.equal(run.evaluation.evidenceHash, evidenceHash);

    let e = await s.reader.getEscrow(s.escrowId);
    assert.equal(e.status, "ReleaseRequested");
    assert.equal(e.evidenceHash, evidenceHash);
    assert.equal(await s.reader.tokenBalance(s.task.seller), 0n, "agent request alone must not pay the seller");

    await s.buyer.approveRelease(s.escrowId, evidenceHash);
    e = await s.reader.getEscrow(s.escrowId);
    assert.equal(e.status, "Released");
    assert.equal(await s.reader.tokenBalance(s.task.seller), 25n * MICRO);

    assert.equal(audit.records.length, 1);
    assert.equal(audit.records[0]?.txHash, run.tx.hash);
    assert.equal(audit.records[0]?.txStatus, "confirmed");
    assert.equal(run.ledger.totalRequested, 25n * MICRO);
  });

  it("enforces the spending limit at the policy layer: HOLD, no transaction, escrow untouched", async () => {
    // The contract would accept 150 tUSD8; the agent's policy (max 100) must refuse.
    const s = await setup(150n * MICRO);
    const audit = new MemoryAuditSink();
    const run = await runAgent(
      { reader: s.reader, agent: s.agent, audit },
      { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, ledger: emptyLedger(), now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
    );
    assert.equal(run.evaluation.decision, "HOLD");
    assert.deepEqual(run.evaluation.reasons, ["AMOUNT_EXCEEDS_TASK_LIMIT"]);
    assert.equal(run.tx, null);
    assert.equal((await s.reader.getEscrow(s.escrowId)).status, "Funded");
    assert.equal(audit.records[0]?.txStatus, "not_sent");
    assert.equal(audit.records[0]?.txHash, null);
  });

  it("enforces the cumulative budget across escrows", async () => {
    const s = await setup(30n * MICRO);
    const ledger = { requestedTaskHashes: new Set<`0x${string}`>(), totalRequested: 230n * MICRO };
    const run = await runAgent(
      { reader: s.reader, agent: s.agent, audit: new MemoryAuditSink() },
      { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, ledger, now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
    );
    assert.deepEqual(run.evaluation.reasons, ["BUDGET_EXCEEDED"]);
    assert.equal(run.tx, null);
  });

  it("refuses to run with a key that is not the escrow's agent", async () => {
    const s = await setup();
    const impostor = createAgentActions(s.target, s.f.stranger);
    await assert.rejects(
      runAgent(
        { reader: s.reader, agent: impostor, audit: new MemoryAuditSink() },
        { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, ledger: emptyLedger(), now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
      ),
      /is not the agent/,
    );
  });

  it("derives the ledger from the chain, so a caller cannot reset the cap", async () => {
    const s = await setup(30n * MICRO);
    await runAgent(
      { reader: s.reader, agent: s.agent, audit: new MemoryAuditSink() },
      { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
    );
    const ledger = await loadLedgerFromChain(s.reader, s.agent.account);
    assert.equal(ledger.totalRequested, 30n * MICRO);
    assert.ok(ledger.requestedTaskHashes.has(computeTaskHash(s.task)));

    // Same escrow again, with no ledger supplied: the service must see the
    // request it already sent, not start from zero.
    const again = await runAgent(
      { reader: s.reader, agent: s.agent, audit: new MemoryAuditSink() },
      { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
    );
    assert.equal(again.evaluation.decision, "HOLD");
    assert.ok(again.evaluation.reasons.includes("DUPLICATE_TASK"));
    assert.equal(again.tx, null);
  });

  it("does not count a rejected request against the budget", async () => {
    const s = await setup(30n * MICRO);
    const evidenceHash = computeEvidenceHash(s.evidence);
    await s.agent.requestRelease(s.escrowId, evidenceHash);
    assert.equal((await loadLedgerFromChain(s.reader, s.agent.account)).totalRequested, 30n * MICRO);
    await s.buyer.rejectRelease(s.escrowId);
    const after = await loadLedgerFromChain(s.reader, s.agent.account);
    assert.equal(after.totalRequested, 0n);
    assert.equal(after.requestedTaskHashes.size, 0);
  });

  it("records the hash of a transaction that reverted on inclusion", async () => {
    const s = await setup();
    const audit = new MemoryAuditSink();
    const revertedHash = hashOf("reverted-tx");
    const failing = {
      account: s.agent.account,
      requestRelease: async () => {
        throw new TransactionRevertedError(revertedHash, "reverted");
      },
    };
    await assert.rejects(
      runAgent(
        { reader: s.reader, agent: failing, audit },
        { escrowId: s.escrowId, task: s.task, evidence: s.evidence, policy: DEFAULT_POLICY, now: Number(await s.f.now()), chainId: LOCAL_HARDHAT_CHAIN_ID },
      ),
      TransactionRevertedError,
    );
    assert.equal(audit.records.length, 1);
    assert.equal(audit.records[0]?.txStatus, "failed");
    assert.equal(audit.records[0]?.txHash, revertedHash);
  });
});
