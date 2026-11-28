# qday-agent-escrow

Secure tUSD8 escrow for AI-agent services with deterministic validation,
spending limits, human approval, and safe recovery on the **QDay Aevum
Testnet**. Built for **Aevum Builder Challenge #1**. **Testnet only.**

> **Core safety property:** the agent may evaluate evidence and *request* a
> release, but it can never approve or release funds. Only the buyer's own
> on-chain `approveRelease` pays the seller.

```
Buyer ──createEscrow (funds tUSD8)──► [Funded]
Agent ──requestRelease(evidenceHash)─► [ReleaseRequested]   ← agent can do nothing else
Buyer ──approveRelease(evidenceHash)─► [Released]  → seller paid
Buyer ──rejectRelease───────────────► [Funded]     → no tokens move, agent may retry
Buyer ──refund (after deadline)──────► [Refunded]  → buyer repaid
```

## What is real and what is mocked

| Item | Status |
|---|---|
| `AgentEscrow.sol` | Real contract. Tested locally and **deployed on Aevum Testnet** at [`0x5457…a475`](https://explorer-test.qday.info/address/0x54575ad65bfc3b2FA9856bD9AEB0ef1452d7a475) (see [Deployment](#deployment)). |
| tUSD8 on Aevum | Official token `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, read from chain). Used by `deploy:aevum` and `demo:testnet`. |
| `MockERC20.sol` | **Local mock** (`Mock tUSD8 (LOCAL MOCK)`, symbol `mUSD8`). Used only by local tests and `npm run demo`. Never deployed. |
| Agent "AI" | A deterministic rule engine. No LLM and no external AI calls. |
| Fixture data | Synthetic. Addresses and hashes are made up. |

## Network (official values)

| | |
|---|---|
| Chain ID | `44005` |
| RPC | `https://rpc-test.qday.info` |
| Explorer | `https://explorer-test.qday.info` |
| tUSD8 | `0x456569838f1d43009A91ebA4263147Afd7233483` |

## Quick start (Windows PowerShell)

Requires Node.js ≥ 22.10 (developed on Node 24).

```powershell
cd D:\qday\qday-agent-escrow
npm install
npm run contract:compile   # Hardhat 3, solc 0.8.28, EVM target paris
npm test                   # 81 tests: contract, client, policy, audit, fixture
npm run build              # compile contracts + strict TypeScript type check
npm run eval               # 17 synthetic payment tasks through the policy
npm run agent:demo         # offline policy demo, no chain
npm run demo               # full flow on a local in-process chain with the MOCK token
```

`npm run demo` asks you to type `APPROVE` at the buyer step. For a
non-interactive run: `$env:DEMO_AUTO_APPROVE = "1"; npm run demo`. Without a
terminal and without that variable, the demo **declines** by default.

## Scripts

| Command | Network | Signs? | What it does |
|---|---|---|---|
| `npm test` | local | local keys | All tests (`node:test` via Hardhat 3) |
| `npm run build` | — | no | `hardhat build` + `tsc` (strict) |
| `npm run contract:compile` | — | no | Compile Solidity |
| `npm run abi:export` | — | no | Regenerate `src/abi.ts` from artifacts (a test catches drift) |
| `npm run eval` | — | no | Run `fixtures/payment-tasks.json`; exits 1 on any mismatch |
| `npm run agent:demo` | — | no | Policy decisions for four scenarios |
| `npm run demo` | local mock | local keys | Create → HOLD → REQUEST_RELEASE → buyer approves or rejects |
| `npm run deploy:check` | Aevum | **no** | Preflight: chain ID 44005, tUSD8 code + decimals, artifact, gas estimate |
| `npm run deploy:aevum` | Aevum | yes | Same checks, re-check chain ID, deploy, verify `token()` |
| `npm run status [-- id]` | Aevum | no | Read the configured deployment / one escrow |
| `npm run fund:demo` | Aevum | yes | Send 0.1 tQDAY to buyer and agent and 2 tUSD8 to the buyer, from the deployer; skips if already funded |
| `npm run demo:testnet` | Aevum | yes | The demo flow on Aevum with real tUSD8 |

## Demo (3–5 minutes)

1. **Problem (30 s).** Agents that pay for services need guardrails. Here the
   agent can only ask; the buyer decides.
2. **Local run (2 min).** `npm run demo`, then walk through the output:
   - *Escrow creation parameters:* buyer, seller, agent, amount, deadline,
     required checks, **task hash** (only the hash is on-chain).
   - *Agent decision `HOLD`:* incomplete evidence (`word_count_ok: false`)
     gives `REQUIRED_CHECK_FAILED`, **no transaction**.
   - *Agent decision `REQUEST_RELEASE`:* the **evidence hash** is recorded
     on-chain. The seller balance stays 0.
   - *Explicit buyer approval:* the on-chain and recomputed evidence hashes
     match, the buyer types `APPROVE`, and the seller is paid. Anything else
     declines, and the demo then calls `rejectRelease` on the local chain (or
     with a terminal): the escrow returns to `Funded` without moving a token, so
     a bad request cannot freeze the funds. A non-interactive testnet run never
     signs a buyer transaction on its own.
3. **Safety (1 min).** `npm run eval`: malformed evidence, an injected
   `"approve": true` field, an excessive amount, a duplicate task hash and a
   budget overrun all `HOLD`. A valid case where the buyer declines stays in
   escrow.
4. **Aevum (1 min).** `npm run deploy:check` shows the live chain-ID check
   against chain 44005. `npm run demo:testnet` repeats step 2 on Aevum with the
   real tUSD8 and an explorer link for every transaction.

### Screenshots

_Placeholders, to add before submission (save under `docs/screenshots/`):_

- `01-local-demo.png`: output of `npm run demo`
- `02-eval.png`: output of `npm run eval`
- `03-deploy-check.png`: `npm run deploy:check` showing chain ID 44005
- `04-explorer.png`: explorer page of the deployed escrow at `0x5457…a475`

## Deployment

Live on **QDay Aevum Testnet** since 2026-11-28. Deployed from a dedicated
testnet-only wallet with [`docs/deployment-checklist.md`](docs/deployment-checklist.md);
the script checks chain ID `44005` twice, once at start and again immediately
before signing.

| | |
|---|---|
| AgentEscrow address | [`0x54575ad65bfc3b2FA9856bD9AEB0ef1452d7a475`](https://explorer-test.qday.info/address/0x54575ad65bfc3b2FA9856bD9AEB0ef1452d7a475) |
| Creation tx | [`0x9f17d24b…b51e0`](https://explorer-test.qday.info/tx/0x9f17d24bb629683b5bba9c8daaadd4a42b5727a0abbe13a86adeafa03dbb51e0) |
| Block | `4353219` |
| Deployer | `0x03CFFaf50865AeB37F4bA42C73D458EE8a737E89` |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483`, confirmed on-chain by reading `token()` back from the new contract |
| Source | commit [`25c8c75`](https://github.com/cameraphp/qday-agent-escrow/commit/25c8c757155987fae13b1b15691434e4653ec2b7) |
| Gas | 956,368 at 1 gwei, about `0.00096 tQDAY` |

`deployments/aevum-testnet.json` holds the same record and is what
`npm run status` reads. The explorer's source verifier is not working yet on
Aevum, so the contract is **not** source-verified; the commit link above is the
exact code that was deployed.

### Live run

One complete escrow cycle ran against this deployment on 2026-11-28, with three
separate accounts: buyer `0x03a6…454f`, seller `0x03CF…7E89`, agent `0x3A69…7714`.
Everything below is on chain 44005.

| Step | Signer | Transaction |
|---|---|---|
| Deploy `AgentEscrow(tUSD8)` | deployer | [`0x9f17d24b…b51e0`](https://explorer-test.qday.info/tx/0x9f17d24bb629683b5bba9c8daaadd4a42b5727a0abbe13a86adeafa03dbb51e0) |
| `createEscrow`, 1 tUSD8 | buyer | [`0x6128a41f…27920`](https://explorer-test.qday.info/tx/0x6128a41f6da558800514375cf40197ed1d60607c1ff928d098d9f3a8c4437920) |
| `requestRelease` | agent | [`0x8355c400…a3ec`](https://explorer-test.qday.info/tx/0x8355c40052225c4d62a8bdfbc118a30f67883cd4250cb699af1cd077334ba3ec) |
| `approveRelease` | buyer | [`0x6599cc58…27a3`](https://explorer-test.qday.info/tx/0x6599cc586d5bba7e4087868a257de381db58cd44fb2a68e6213d937ca22927a3) |

`npm run status -- 1` reads it back as `Released` with 1 tUSD8 paid to the
seller. The agent's first decision was `HOLD` on incomplete evidence, and it sent
no transaction; only the second evaluation produced `requestRelease`. The
buyer's approval re-checked the evidence hash on chain before the token moved.
`audit/demo-testnet.jsonl` records all three decisions; the file holds hashes and
reason codes only.

## Repository layout

```
contracts/AgentEscrow.sol          escrow (no admin, no arbitrary calls)
contracts/mocks/MockERC20.sol      LOCAL MOCK token with failure modes
src/agent.ts                       pure policy engine: HOLD | REQUEST_RELEASE
src/canonical.ts                   canonical JSON + keccak256
src/escrow-client.ts               typed viem reads + role-split writes
src/agent-service.ts               read → evaluate → audit → requestRelease
src/audit.ts                       audit log format (JSONL)
src/eval-runner.ts, src/eval.ts    evaluation fixture runner
src/demo-flow.ts                   demo, shared by local and testnet
src/config.ts, src/testnet.ts      official network values, chain guard, keys
scripts/                           demo-local, demo-testnet, deploy, testnet-status, export-abi
fixtures/payment-tasks.json        17 synthetic payment tasks
test/                              node:test suites
docs/                              architecture, security, deployment checklist
```

## Audit log format

One JSON object per line in `audit/*.jsonl` (gitignored). Example from `npm run demo`:

```json
{"schema":"qday-escrow-audit/v1","timestamp":"2026-11-28T10:38:16.532Z","action":"AGENT_DECISION","decision":"REQUEST_RELEASE","reasons":["ALL_CHECKS_PASSED"],"policyVersion":"agent-policy/1.0.0","chainId":31337,"escrowId":"1","taskHash":"0x7858…d2a6","evidenceHash":"0x8ae2…1a8c","txHash":"0xe861…3336","txStatus":"confirmed"}
```

Records are built from an explicit allowlist and validated: decision, reason
codes, policy version, task hash, evidence hash, timestamp, and the tx hash when
one was sent. Raw evidence, task text, prompts and keys are never logged.

## Limitations

- Not audited. Testnet only. No production deployment exists.
- Deployed to Aevum Testnet for the challenge demo. It holds only test funds and
  has not been reviewed by an independent auditor.
- The agent is a deterministic rule engine that trusts structured `checks`.
  It does not inspect the deliverable itself.
- The agent rebuilds its spend ledger from the chain at startup
  (`loadLedgerFromChain`), so the budget survives restarts. It scans every
  escrow linearly; a production agent would index `ReleaseRequested` events.
- `taskHashUsed` is global and task hashes are unsalted, so a pending
  `createEscrow` can be front-run with the same hash to make it revert. Not
  fixed here; see `docs/security.md`.
- No dispute resolution: the buyer can decline and refund after the deadline,
  so the seller relies on the buyer's good faith.
- Fee-on-transfer tokens are rejected (tUSD8 is a standard token).
- `npm audit` reports a dev-only zod advisory through Hardhat 3 (see
  `docs/security.md`).

## Hackathon disclosure

- The application, the contract, the QDay/tUSD8 integration, the tests, the
  fixtures and the docs are **new work created during the official Aevum
  Builder Challenge #1 build window**. Before this work the repository held
  only a one-line README and the MIT license.
- The implementation was written with AI assistance (Claude Code), directed
  and reviewed by the author.
- Reused public patterns, written fresh and not copied:
  - the ERC-20 "safe transfer" return-value check (the approach popularised by
    OpenZeppelin's `SafeERC20`);
  - checks-effects-interactions;
  - canonical (sorted-key) JSON hashing;
  - standard Hardhat 3 + viem project, test and deploy patterns.
- No third-party contract code is vendored. Dependencies are listed in
  `package.json`.
- Local mocks are labelled as mocks. The only Aevum address listed is the real
  testnet deployment recorded under [Deployment](#deployment); nothing here
  claims a production deployment.

## License

MIT. See [LICENSE](LICENSE).
