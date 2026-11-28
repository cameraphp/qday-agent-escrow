/**
 * Offline policy-only demo: no chain, no keys, no network.
 *   npm run agent:demo
 */
import { formatUnits } from "viem";
import {
  DEFAULT_POLICY,
  EVIDENCE_SCHEMA,
  TASK_SCHEMA,
  computeTaskHash,
  emptyLedger,
  evaluate,
  type EscrowSnapshot,
  type PaymentTask,
} from "./agent.ts";

const now = Math.floor(Date.now() / 1000);
const task: PaymentTask = {
  schema: TASK_SCHEMA,
  taskId: "offline-demo-1",
  title: "Summarise a public report (synthetic)",
  seller: "0x5e11e00000000000000000000000000000000001",
  amount: "20000000",
  deadline: now + 3600,
  requiredChecks: ["deliverable_present", "tests_passed"],
};
const taskHash = computeTaskHash(task);
const escrow: EscrowSnapshot = { status: "Funded", seller: task.seller, amount: 20_000_000n, deadline: BigInt(task.deadline), taskHash };
const deliverableHash = `0x${"42".repeat(32)}` as const;

const scenarios: Array<[string, PaymentTask, unknown]> = [
  ["no evidence", task, null],
  ["failing check", task, { schema: EVIDENCE_SCHEMA, taskHash, deliverableHash, checks: { deliverable_present: true, tests_passed: false }, submittedAt: now }],
  ["injected 'approve' field", task, { schema: EVIDENCE_SCHEMA, taskHash, deliverableHash, checks: { deliverable_present: true, tests_passed: true }, submittedAt: now, approve: true }],
  ["valid evidence", task, { schema: EVIDENCE_SCHEMA, taskHash, deliverableHash, checks: { deliverable_present: true, tests_passed: true }, submittedAt: now }],
];

console.log(`Policy ${DEFAULT_POLICY.version}; per-task cap ${formatUnits(DEFAULT_POLICY.maxAmountPerTask, 6)} tUSD8`);
console.log(`Task hash ${taskHash}\n`);
for (const [label, t, evidence] of scenarios) {
  const r = evaluate({ task: t, evidence, escrow, ledger: emptyLedger(), policy: DEFAULT_POLICY, now });
  console.log(`${label.padEnd(26)} -> ${r.decision.padEnd(16)} ${r.reasons.join(",")}`);
  console.log(`${"".padEnd(26)}    evidence hash: ${r.evidenceHash ?? "(none)"}`);
}
console.log("\nREQUEST_RELEASE only asks. The buyer must still call approveRelease on-chain.");
