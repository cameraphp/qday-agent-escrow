/**
 * Contract tests for AgentEscrow against a LOCAL MOCK ERC-20 on Hardhat's
 * in-process simulated chain. Nothing here touches Aevum Testnet.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { zeroAddress, zeroHash } from "viem";
import { FailureMode, MICRO, ONE_HOUR, Status, deployFixture, expectCustomError, hashOf } from "./helpers.ts";

const EVIDENCE = hashOf("evidence-v1");

describe("AgentEscrow — creation and funding", () => {
  it("pulls the exact amount from the buyer and stores a Funded escrow", async () => {
    const f = await deployFixture();
    const { id, amount, taskHash, deadline } = await f.createFunded({ amount: 40n * MICRO });

    const e = await f.escrow.read.getEscrow([id]);
    assert.equal(id, 1n);
    assert.equal(e.status, Status.Funded);
    assert.equal(e.buyer.toLowerCase(), f.buyer.account.address.toLowerCase());
    assert.equal(e.seller.toLowerCase(), f.seller.account.address.toLowerCase());
    assert.equal(e.agent.toLowerCase(), f.agent.account.address.toLowerCase());
    assert.equal(e.amount, amount);
    assert.equal(e.deadline, deadline);
    assert.equal(e.taskHash, taskHash);
    assert.equal(e.evidenceHash, zeroHash);
    assert.equal(await f.token.read.balanceOf([f.escrow.address]), amount);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 1_000n * MICRO - amount);
    assert.equal(await f.escrow.read.taskHashUsed([taskHash]), true);
  });

  it("emits EscrowCreated", async () => {
    const f = await deployFixture();
    const { id, taskHash } = await f.createFunded({ taskLabel: "event-task" });
    const logs = await f.escrow.getEvents.EscrowCreated({ id }, { fromBlock: 0n });
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.args.taskHash, taskHash);
  });

  it("rejects invalid parameters", async () => {
    const f = await deployFixture();
    const s = f.seller.account.address;
    const a = f.agent.account.address;
    const t = await f.now();
    const as = { account: f.buyer.account };
    await f.token.write.approve([f.escrow.address, 100n * MICRO], as);

    await expectCustomError(f.escrow.write.createEscrow([zeroAddress, a, MICRO, t + ONE_HOUR, hashOf("x")], as), "ZeroAddress");
    await expectCustomError(f.escrow.write.createEscrow([s, zeroAddress, MICRO, t + ONE_HOUR, hashOf("x")], as), "ZeroAddress");
    await expectCustomError(f.escrow.write.createEscrow([f.buyer.account.address, a, MICRO, t + ONE_HOUR, hashOf("x")], as), "InvalidParties");
    await expectCustomError(f.escrow.write.createEscrow([s, s, MICRO, t + ONE_HOUR, hashOf("x")], as), "InvalidParties");
    await expectCustomError(f.escrow.write.createEscrow([s, a, 0n, t + ONE_HOUR, hashOf("x")], as), "InvalidAmount");
    await expectCustomError(f.escrow.write.createEscrow([s, a, MICRO, t - 1n, hashOf("x")], as), "InvalidDeadline");
    await expectCustomError(f.escrow.write.createEscrow([s, a, MICRO, t + 91n * 24n * ONE_HOUR, hashOf("x")], as), "InvalidDeadline");
    await expectCustomError(f.escrow.write.createEscrow([s, a, MICRO, t + ONE_HOUR, zeroHash], as), "InvalidTaskHash");
    assert.equal(await f.escrow.read.escrowCount(), 0n);
  });

  it("fails without a token allowance and leaves no state behind", async () => {
    const f = await deployFixture();
    const t = await f.now();
    await expectCustomError(
      f.escrow.write.createEscrow([f.seller.account.address, f.agent.account.address, MICRO, t + ONE_HOUR, hashOf("no-allowance")], {
        account: f.buyer.account,
      }),
      "TokenTransferFailed",
    );
    assert.equal(await f.escrow.read.escrowCount(), 0n);
    assert.equal(await f.escrow.read.taskHashUsed([hashOf("no-allowance")]), false);
  });
});

describe("AgentEscrow — agent-only release request", () => {
  it("lets only the assigned agent request a release", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    for (const who of [f.buyer, f.seller, f.stranger]) {
      await expectCustomError(f.escrow.write.requestRelease([id, EVIDENCE], { account: who.account }), "NotAgent");
    }
  });

  it("records the evidence hash and moves no tokens", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });

    const e = await f.escrow.read.getEscrow([id]);
    assert.equal(e.status, Status.ReleaseRequested);
    assert.equal(e.evidenceHash, EVIDENCE);
    assert.equal(await f.token.read.balanceOf([f.escrow.address]), amount);
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), 0n);
    const logs = await f.escrow.getEvents.ReleaseRequested({ id }, { fromBlock: 0n });
    assert.equal(logs[0]?.args.evidenceHash, EVIDENCE);
  });

  it("rejects a zero evidence hash and requests after the deadline", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await expectCustomError(f.escrow.write.requestRelease([id, zeroHash], { account: f.agent.account }), "InvalidEvidenceHash");
    await f.increaseTime(ONE_HOUR + 1n);
    await expectCustomError(f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account }), "DeadlinePassed");
  });
});

describe("AgentEscrow — buyer-only release approval", () => {
  it("never lets the agent, seller or a stranger approve", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    for (const who of [f.agent, f.seller, f.stranger]) {
      await expectCustomError(f.escrow.write.approveRelease([id, EVIDENCE], { account: who.account }), "NotBuyer");
    }
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.ReleaseRequested);
  });

  it("requires a prior agent request", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await expectCustomError(f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account }), "InvalidStatus");
  });

  it("binds the approval to the exact evidence hash the buyer reviewed", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await expectCustomError(
      f.escrow.write.approveRelease([id, hashOf("something-else")], { account: f.buyer.account }),
      "EvidenceMismatch",
    );
  });

  it("pays the seller only after explicit buyer approval", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), 0n);

    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Released);
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), amount);
    assert.equal(await f.token.read.balanceOf([f.escrow.address]), 0n);
  });

  it("still allows buyer approval after the deadline if nobody refunded", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.increaseTime(ONE_HOUR + 1n);
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), amount);
  });

  it("exposes no admin or withdrawal function in the ABI", async () => {
    const f = await deployFixture();
    const writes = f.escrow.abi
      .filter((x) => x.type === "function" && x.stateMutability !== "view")
      .map((x) => (x as { name: string }).name)
      .sort();
    assert.deepEqual(writes, ["approveRelease", "createEscrow", "refund", "rejectRelease", "requestRelease"]);
  });
});

describe("AgentEscrow — buyer can reject a bad release request", () => {
  it("lets only the buyer reject", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    for (const who of [f.agent, f.seller, f.stranger]) {
      await expectCustomError(f.escrow.write.rejectRelease([id], { account: who.account }), "NotBuyer");
    }
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.ReleaseRequested);
  });

  it("returns the escrow to Funded and clears the evidence hash", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.rejectRelease([id], { account: f.buyer.account });

    const e = await f.escrow.read.getEscrow([id]);
    assert.equal(e.status, Status.Funded);
    assert.equal(e.evidenceHash, zeroHash);
    assert.equal(await f.token.read.balanceOf([f.escrow.address]), amount);
    const logs = await f.escrow.getEvents.ReleaseRejected({ id }, { fromBlock: 0n });
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.args.buyer?.toLowerCase(), f.buyer.account.address.toLowerCase());
  });

  it("lets the agent request again after a rejection, so a bad request cannot lock the buyer", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    // A compromised agent files a garbage request immediately.
    await f.escrow.write.requestRelease([id, hashOf("garbage")], { account: f.agent.account });
    await f.escrow.write.rejectRelease([id], { account: f.buyer.account });
    // The normal flow continues with proper evidence.
    const good = hashOf("evidence-v2");
    await f.escrow.write.requestRelease([id, good], { account: f.agent.account });
    assert.equal((await f.escrow.read.getEscrow([id])).evidenceHash, good);
    await f.escrow.write.approveRelease([id, good], { account: f.buyer.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Released);
  });

  it("only accepts a rejection while a request is pending", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await expectCustomError(f.escrow.write.rejectRelease([id], { account: f.buyer.account }), "InvalidStatus");
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    await expectCustomError(f.escrow.write.rejectRelease([id], { account: f.buyer.account }), "InvalidStatus");
  });

  it("does not let a rejection move funds", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.rejectRelease([id], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.escrow.address]), amount);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 1_000n * MICRO - amount);
  });

  it("does not let a stale approval survive a rejection and a new request", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    const first = hashOf("evidence-v1");
    const second = hashOf("evidence-v2");
    await f.escrow.write.requestRelease([id, first], { account: f.agent.account });
    await f.escrow.write.rejectRelease([id], { account: f.buyer.account });
    await f.escrow.write.requestRelease([id, second], { account: f.agent.account });

    // The hash the buyer saw before the rejection must not approve the new request.
    await expectCustomError(f.escrow.write.approveRelease([id, first], { account: f.buyer.account }), "EvidenceMismatch");
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), 0n);

    await f.escrow.write.approveRelease([id, second], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), amount);
  });
});

describe("AgentEscrow — deadline boundary", () => {
  it("rejects a refund at exactly the deadline", async () => {
    const f = await deployFixture();
    const { id, deadline } = await f.createFunded();
    await f.testClient.setNextBlockTimestamp({ timestamp: deadline });
    await expectCustomError(f.escrow.write.refund([id], { account: f.buyer.account }), "DeadlineNotReached");
    await f.increaseTime(1n);
    await f.escrow.write.refund([id], { account: f.buyer.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Refunded);
  });

  it("still accepts an agent request at exactly the deadline", async () => {
    const f = await deployFixture();
    const { id, deadline } = await f.createFunded();
    await f.testClient.setNextBlockTimestamp({ timestamp: deadline });
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.ReleaseRequested);
  });
});

describe("AgentEscrow — refund only after the deadline", () => {
  it("rejects refunds before the deadline", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await expectCustomError(f.escrow.write.refund([id], { account: f.buyer.account }), "DeadlineNotReached");
  });

  it("refunds a Funded escrow to the buyer after the deadline", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.increaseTime(ONE_HOUR + 1n);
    await f.escrow.write.refund([id], { account: f.buyer.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Refunded);
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 1_000n * MICRO);
  });

  it("refunds an unapproved ReleaseRequested escrow after the deadline", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.increaseTime(ONE_HOUR + 1n);
    await f.escrow.write.refund([id], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.buyer.account.address]), 1_000n * MICRO);
  });

  it("lets only the buyer refund", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.increaseTime(ONE_HOUR + 1n);
    for (const who of [f.agent, f.seller, f.stranger]) {
      await expectCustomError(f.escrow.write.refund([id], { account: who.account }), "NotBuyer");
    }
  });
});

describe("AgentEscrow — replay and state-transition rejection", () => {
  it("rejects a second release request", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await expectCustomError(f.escrow.write.requestRelease([id, hashOf("evidence-v2")], { account: f.agent.account }), "InvalidStatus");
  });

  it("rejects double approval and refund after release", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    await expectCustomError(f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account }), "InvalidStatus");
    await f.increaseTime(ONE_HOUR + 1n);
    await expectCustomError(f.escrow.write.refund([id], { account: f.buyer.account }), "InvalidStatus");
  });

  it("rejects approval, request and second refund after a refund", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.increaseTime(ONE_HOUR + 1n);
    await f.escrow.write.refund([id], { account: f.buyer.account });
    await expectCustomError(f.escrow.write.refund([id], { account: f.buyer.account }), "InvalidStatus");
    await expectCustomError(f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account }), "InvalidStatus");
    await expectCustomError(f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account }), "InvalidStatus");
  });

  it("rejects reusing a task hash, even after the first escrow is closed", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded({ taskLabel: "same-task" });
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    await expectCustomError(f.createFunded({ taskLabel: "same-task" }), "DuplicateTaskHash");
  });

  it("rejects actions on unknown escrow ids", async () => {
    const f = await deployFixture();
    await expectCustomError(f.escrow.write.requestRelease([99n, EVIDENCE], { account: f.agent.account }), "NotAgent");
    await expectCustomError(f.escrow.write.approveRelease([99n, EVIDENCE], { account: f.buyer.account }), "NotBuyer");
    await expectCustomError(f.escrow.write.rejectRelease([99n], { account: f.buyer.account }), "NotBuyer");
    await expectCustomError(f.escrow.write.refund([99n], { account: f.buyer.account }), "NotBuyer");
  });
});

describe("AgentEscrow — token transfer failure handling", () => {
  it("rejects funding when the token returns false or reverts, leaving no state", async () => {
    for (const mode of [FailureMode.ReturnFalse, FailureMode.Revert]) {
      const f = await deployFixture();
      await f.token.write.setFailureMode([mode]);
      await expectCustomError(f.createFunded({ taskLabel: "fail-fund" }), "TokenTransferFailed");
      assert.equal(await f.escrow.read.escrowCount(), 0n);
      assert.equal(await f.escrow.read.taskHashUsed([hashOf("fail-fund")]), false);
    }
  });

  it("rejects fee-on-transfer funding that would leave the escrow short", async () => {
    const f = await deployFixture();
    await f.token.write.setFailureMode([FailureMode.TakeFee]);
    await expectCustomError(f.createFunded(), "UnexpectedFundingAmount");
  });

  it("keeps funds and state intact when the release transfer fails, then succeeds on retry", async () => {
    const f = await deployFixture();
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });

    for (const mode of [FailureMode.ReturnFalse, FailureMode.Revert]) {
      await f.token.write.setFailureMode([mode]);
      await expectCustomError(f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account }), "TokenTransferFailed");
      assert.equal((await f.escrow.read.getEscrow([id])).status, Status.ReleaseRequested);
      assert.equal(await f.token.read.balanceOf([f.escrow.address]), amount);
    }

    await f.token.write.setFailureMode([FailureMode.None]);
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), amount);
  });

  it("keeps the escrow refundable when the refund transfer fails", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await f.increaseTime(ONE_HOUR + 1n);
    await f.token.write.setFailureMode([FailureMode.ReturnFalse]);
    await expectCustomError(f.escrow.write.refund([id], { account: f.buyer.account }), "TokenTransferFailed");
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Funded);
    await f.token.write.setFailureMode([FailureMode.None]);
    await f.escrow.write.refund([id], { account: f.buyer.account });
    assert.equal((await f.escrow.read.getEscrow([id])).status, Status.Refunded);
  });

  it("accepts tokens that return no value on transfer", async () => {
    const f = await deployFixture();
    await f.token.write.setFailureMode([FailureMode.NoReturnValue]);
    const { id, amount } = await f.createFunded();
    await f.escrow.write.requestRelease([id, EVIDENCE], { account: f.agent.account });
    await f.escrow.write.approveRelease([id, EVIDENCE], { account: f.buyer.account });
    assert.equal(await f.token.read.balanceOf([f.seller.account.address]), amount);
  });
});

describe("test helper sanity", () => {
  it("expectCustomError fails on the wrong error name and on success", async () => {
    const f = await deployFixture();
    const { id } = await f.createFunded();
    await assert.rejects(expectCustomError(f.escrow.write.requestRelease([id, EVIDENCE], { account: f.buyer.account }), "NotBuyer"));
    await assert.rejects(expectCustomError(f.escrow.read.escrowCount(), "NotAgent"));
  });
});
