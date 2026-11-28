/**
 * The 3–5 minute demo, shared by the local-mock demo (scripts/demo-local.ts)
 * and the real Aevum Testnet demo (scripts/demo-testnet.ts).
 *
 *   1. Buyer creates + funds an escrow (parameters printed).
 *   2. Agent evaluates incomplete evidence      -> HOLD (no transaction).
 *   3. Agent evaluates complete evidence        -> REQUEST_RELEASE (tx).
 *   4. Buyer reviews the evidence hash and explicitly approves (or not).
 */
import { createInterface } from "node:readline/promises";
import { formatUnits, keccak256, stringToHex, type Address, type Hex } from "viem";
import {
  DEFAULT_POLICY,
  EVIDENCE_SCHEMA,
  TASK_SCHEMA,
  computeEvidenceHash,
  computeTaskHash,
  parseEvidence,
  type Evidence,
  type PaymentTask,
} from "./agent.ts";
import { runAgent } from "./agent-service.ts";
import { createAuditRecord, type AuditSink } from "./audit.ts";
import type { AgentActions, BuyerActions, EscrowReader } from "./escrow-client.ts";

export interface DemoContext {
  modeLabel: string;
  chainId: number;
  reader: EscrowReader;
  buyer: BuyerActions;
  agent: AgentActions;
  seller: Address;
  tokenSymbol: string;
  decimals: number;
  audit: AuditSink;
  auditPath: string;
  now: () => Promise<number>;
  /** Returns an explorer URL on a real testnet, null on the local mock chain. */
  txLink: (hash: Hex) => string | null;
  addressLink: (address: Address) => string | null;
  /** Explicit buyer confirmation. Must return true only on a deliberate "yes". */
  confirmBuyer: (question: string) => Promise<boolean>;
  /**
   * True when a buyer transaction may be sent after a decline: always on the
   * local mock chain, and on a real chain only with an interactive terminal.
   * Prevents an unattended testnet run from signing a transaction nobody asked
   * for.
   */
  buyerTxAllowed: boolean;
}

export interface DemoOptions {
  amount: bigint;
  durationSeconds: number;
}

export async function runDemoFlow(ctx: DemoContext, opts: DemoOptions): Promise<void> {
  const fmt = (v: bigint) => `${formatUnits(v, ctx.decimals)} ${ctx.tokenSymbol}`;
  const link = (hash: Hex) => ctx.txLink(hash) ?? "(local chain: no explorer link)";

  heading(`QDay Agent Escrow demo — ${ctx.modeLabel}`);
  const escrowLink = ctx.addressLink(ctx.reader.escrowAddress);
  console.log(`Escrow contract : ${ctx.reader.escrowAddress}${escrowLink ? `\n                  ${escrowLink}` : ""}`);
  console.log(`Token           : ${await ctx.reader.token()} (${ctx.tokenSymbol})`);
  console.log(`Policy          : ${DEFAULT_POLICY.version}, max ${fmt(DEFAULT_POLICY.maxAmountPerTask)}/task, ` +
    `max ${fmt(DEFAULT_POLICY.maxTotalRequested)} total`);

  // ---- 1. Escrow creation parameters -------------------------------------
  const start = await ctx.now();
  const task: PaymentTask = {
    schema: TASK_SCHEMA,
    taskId: `demo-${start}`,
    title: "Translate a 300-word product FAQ to Spanish (synthetic demo task)",
    seller: ctx.seller,
    amount: opts.amount.toString(),
    deadline: start + opts.durationSeconds,
    requiredChecks: ["deliverable_present", "word_count_ok", "language_es"],
  };
  const taskHash = computeTaskHash(task);

  heading("1. Buyer creates and funds the escrow");
  console.log(`Buyer           : ${ctx.buyer.account}`);
  console.log(`Seller          : ${task.seller}`);
  console.log(`Agent           : ${ctx.agent.account}`);
  console.log(`Amount          : ${fmt(opts.amount)}`);
  console.log(`Deadline        : ${new Date(task.deadline * 1000).toISOString()}`);
  console.log(`Required checks : ${task.requiredChecks.join(", ")}`);
  console.log(`Task hash       : ${taskHash}   (only this hash goes on-chain)`);

  const approval = await ctx.buyer.approveToken(opts.amount);
  console.log(`approve tx      : ${approval.hash}  ${link(approval.hash)}`);
  const created = await ctx.buyer.createEscrow({
    seller: task.seller,
    agent: ctx.agent.account,
    amount: opts.amount,
    deadline: BigInt(task.deadline),
    taskHash,
  });
  console.log(`createEscrow tx : ${created.hash}  ${link(created.hash)}`);
  console.log(`Escrow id       : ${created.escrowId} — status ${(await ctx.reader.getEscrow(created.escrowId)).status}`);

  const deliverableHash = keccak256(stringToHex("synthetic translated FAQ text"));
  const runInput = { escrowId: created.escrowId, task, policy: DEFAULT_POLICY, chainId: ctx.chainId };
  const deps = { reader: ctx.reader, agent: ctx.agent, audit: ctx.audit };

  // ---- 2. Incomplete evidence -> HOLD -------------------------------------
  heading("2. Agent evaluates INCOMPLETE evidence");
  const incomplete: Evidence = {
    schema: EVIDENCE_SCHEMA,
    taskHash,
    deliverableHash,
    checks: { deliverable_present: true, word_count_ok: false, language_es: true },
    submittedAt: await ctx.now(),
  };
  const first = await runAgent(deps, { ...runInput, evidence: incomplete, now: await ctx.now() });
  printDecision(first.evaluation.decision, first.evaluation.reasons, first.evaluation.evidenceHash);
  console.log("Transaction     : none — HOLD never touches the chain");

  // ---- 3. Complete evidence -> REQUEST_RELEASE ----------------------------
  heading("3. Agent evaluates COMPLETE evidence");
  const complete: Evidence = { ...incomplete, checks: { ...incomplete.checks, word_count_ok: true }, submittedAt: await ctx.now() };
  const second = await runAgent(deps, { ...runInput, evidence: complete, now: await ctx.now() });
  printDecision(second.evaluation.decision, second.evaluation.reasons, second.evaluation.evidenceHash);
  if (!second.tx || second.evaluation.decision !== "REQUEST_RELEASE") {
    console.log("Agent did not request a release; demo stops here. Funds stay in escrow.");
    return;
  }
  console.log(`requestRelease  : ${second.tx.hash}  ${link(second.tx.hash)}`);
  const afterRequest = await ctx.reader.getEscrow(created.escrowId);
  console.log(`Escrow status   : ${afterRequest.status}`);
  console.log(`Seller balance  : ${fmt(await ctx.reader.tokenBalance(task.seller))}  <- unchanged: the agent cannot pay anyone`);

  // ---- 4. Explicit buyer approval -----------------------------------------
  heading("4. Buyer reviews and decides (explicit human step)");
  // Recompute from the serialised evidence the buyer would actually receive,
  // not from the in-memory object the agent already holds.
  const received = parseEvidence(JSON.parse(JSON.stringify(complete)));
  const recomputed = received ? computeEvidenceHash(received) : null;
  console.log(`Evidence hash on-chain : ${afterRequest.evidenceHash}`);
  console.log(`Evidence hash recomputed from the evidence the buyer received: ${recomputed}`);
  console.log(`Match           : ${recomputed === afterRequest.evidenceHash ? "YES" : "NO — do not approve"}`);

  const approved =
    recomputed === afterRequest.evidenceHash &&
    (await ctx.confirmBuyer(`Release ${fmt(opts.amount)} from escrow #${created.escrowId} to ${task.seller}?`));

  const buyerBase = {
    reasons: [],
    policyVersion: DEFAULT_POLICY.version,
    chainId: ctx.chainId,
    escrowId: created.escrowId.toString(),
    taskHash,
    evidenceHash: afterRequest.evidenceHash,
  };
  if (!approved) {
    console.log("Buyer did NOT approve.");
    if (!ctx.buyerTxAllowed) {
      // Non-interactive real-chain run: do not sign on the buyer's behalf.
      ctx.audit.append(createAuditRecord({ ...buyerBase, action: "BUYER_APPROVAL", decision: "BUYER_DECLINED", txHash: null, txStatus: "not_sent" }));
      console.log("No terminal and not the local chain: no rejection sent.");
      console.log("The request stays pending; the buyer can reject or refund later.");
    } else {
      const rejected = await ctx.buyer.rejectRelease(created.escrowId);
      ctx.audit.append(createAuditRecord({ ...buyerBase, action: "BUYER_REJECTION", decision: "BUYER_REJECTED", txHash: rejected.hash, txStatus: "confirmed" }));
      console.log(`rejectRelease   : ${rejected.hash}  ${link(rejected.hash)}`);
      console.log(`Escrow status   : ${(await ctx.reader.getEscrow(created.escrowId)).status}`);
      console.log("No tokens moved. The agent may request again with better evidence; funds stay in escrow until the deadline.");
    }
  } else {
    const release = await ctx.buyer.approveRelease(created.escrowId, afterRequest.evidenceHash);
    ctx.audit.append(createAuditRecord({ ...buyerBase, action: "BUYER_APPROVAL", decision: "BUYER_APPROVED", txHash: release.hash, txStatus: "confirmed" }));
    console.log(`approveRelease  : ${release.hash}  ${link(release.hash)}`);
  }

  heading("Result");
  console.log(`Escrow status   : ${(await ctx.reader.getEscrow(created.escrowId)).status}`);
  console.log(`Seller balance  : ${fmt(await ctx.reader.tokenBalance(task.seller))}`);
  console.log(`Audit log       : ${ctx.auditPath} (hashes and codes only)`);
}

function printDecision(decision: string, reasons: readonly string[], evidenceHash: Hex | null): void {
  console.log(`Agent decision  : ${decision}`);
  console.log(`Reasons         : ${reasons.join(", ")}`);
  console.log(`Evidence hash   : ${evidenceHash ?? "(none)"}`);
}

function heading(text: string): void {
  console.log(`\n=== ${text} ${"=".repeat(Math.max(0, 70 - text.length))}`);
}

/**
 * Asks the buyer on the terminal. Only the exact word APPROVE counts as yes.
 * Non-interactive runs decline unless DEMO_AUTO_APPROVE=1 is set explicitly.
 *
 * `allowAutoApprove` must be true only on the local mock chain. On a real
 * testnet the human step cannot be skipped by an environment variable, or the
 * "explicit approval" property would quietly disappear from the demo.
 */
export async function terminalConfirm(question: string, allowAutoApprove = false): Promise<boolean> {
  if (allowAutoApprove && process.env.DEMO_AUTO_APPROVE === "1") {
    console.log(`${question}\n[DEMO_AUTO_APPROVE=1] buyer approval simulated for a non-interactive run.`);
    return true;
  }
  if (!process.stdin.isTTY) {
    const hint = allowAutoApprove ? " (set DEMO_AUTO_APPROVE=1 to simulate approval)" : " (testnet runs require a real terminal)";
    console.log(`${question}\nNo interactive terminal: treating as NOT approved${hint}.`);
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question}\nType APPROVE to release, anything else to decline: `);
    return answer.trim() === "APPROVE";
  } finally {
    rl.close();
  }
}
