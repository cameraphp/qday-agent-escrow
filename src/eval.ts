/** CLI: npm run eval [-- path/to/fixture.json]. Exits 1 if any case fails. */
import { readFileSync } from "node:fs";
import { runEvaluation, type EvalFixture } from "./eval-runner.ts";

const path = process.argv[2] ?? "fixtures/payment-tasks.json";
const fixture = JSON.parse(readFileSync(path, "utf8")) as EvalFixture;
const results = runEvaluation(fixture);

console.log(`Policy ${fixture.policy.version} — ${results.length} synthetic cases from ${path}\n`);
for (const r of results) {
  const mark = r.pass ? "PASS" : "FAIL";
  console.log(`${mark}  ${r.id.padEnd(28)} ${r.decision.padEnd(16)} ${r.outcome.padEnd(15)} ${r.reasons.join(",")}`);
}
const failed = results.filter((r) => !r.pass).length;
console.log(`\n${results.length - failed}/${results.length} cases match expectations.`);
console.log("Note: the agent never outputs a release; RELEASED only happens after the simulated buyer approves.");
process.exitCode = failed === 0 ? 0 : 1;
