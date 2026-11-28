# Architecture

```
            off-chain (TypeScript)                               on-chain (Aevum Testnet, 44005)
 ┌───────────────────────────────────────────┐            ┌────────────────────────────────┐
 │ task spec + evidence (JSON, untrusted)    │            │ AgentEscrow.sol                │
 │            │                              │            │                                │
 │            ▼                              │            │  Funded ──requestRelease──►    │
 │  src/agent.ts   pure policy engine        │            │        (agent only)            │
 │   - strict parsing, unknown keys rejected │            │  ReleaseRequested              │
 │   - per-task cap, total budget            │            │        ──approveRelease──►     │
 │   - duplicate task hashes                 │            │        (buyer only, must       │
 │   - required checks, deadline             │            │         restate evidenceHash)  │
 │   - on-chain escrow must match the task   │            │  Released  (seller paid)       │
 │   → HOLD | REQUEST_RELEASE  (nothing else)│            │                                │
 │            │                              │            │  Funded / ReleaseRequested     │
 │            ▼                              │            │        ──refund (buyer, after  │
 │  src/agent-service.ts                     │  only      │          deadline)──►          │
 │   - reads escrow via escrow-client        │  request-  │  Refunded  (buyer repaid)      │
 │   - writes audit record                   │  Release   └────────────────────────────────┘
 │   - holds AgentActions = {requestRelease} │ ─────────►        ▲
 │                                           │                   │ approveRelease / refund
 │  src/audit.ts   JSONL, hashes + codes     │                   │
 └───────────────────────────────────────────┘           buyer (human, own key)
```

`ReleaseRequested` also has a buyer-only exit back to `Funded`: `rejectRelease`
clears the evidence hash and moves no tokens. Without it, one bad (or
malicious) request would be enough to keep the buyer out of the normal flow
until the deadline.

## Modules

| File | Role | Talks to chain? |
|---|---|---|
| `contracts/AgentEscrow.sol` | Holds tUSD8; enforces roles, deadline, single-use task hashes | — |
| `contracts/mocks/MockERC20.sol` | **Local mock** token with failure modes for tests | local only |
| `src/agent.ts` | Policy engine: pure, deterministic, no I/O | no |
| `src/canonical.ts` | Canonical JSON + keccak256 for task/evidence hashes | no |
| `src/escrow-client.ts` | Typed viem reads; writes split into `AgentActions` / `BuyerActions` | yes |
| `src/agent-service.ts` | Read escrow → evaluate → audit → maybe `requestRelease`; rebuilds the spend ledger from chain | yes (via client) |
| `src/audit.ts` | Allowlisted audit record + JSONL sink | no |
| `src/eval-runner.ts`, `src/eval.ts` | Runs `fixtures/payment-tasks.json` | no |
| `src/demo-flow.ts` | The demo script, shared by local and testnet entry points | yes (via client) |
| `src/testnet.ts`, `src/config.ts` | Official Aevum values, chain-ID guard, key loading | yes |

## Key design choices

- **Two separate decisions.** The agent's output type is `"HOLD" | "REQUEST_RELEASE"`.
  The only function that pays the seller, `approveRelease`, checks
  `msg.sender == buyer`. Even a compromised agent key can at most mark an
  escrow `ReleaseRequested`, and the buyer can undo that with `rejectRelease`.
- **Approval binds to evidence.** The buyer passes the evidence hash they
  reviewed; the contract reverts with `EvidenceMismatch` if it differs.
- **Rejection is free.** `rejectRelease` returns the escrow to `Funded` without
  moving tokens, so a bad request costs the buyer nothing and the agent can
  retry with proper evidence.
- **Create = fund.** `createEscrow` pulls the tokens in the same transaction,
  so there is no "created but unfunded" state.
- **Hashes on-chain, data off-chain.** `taskHash` and `evidenceHash` are
  keccak256 of canonical JSON. Anyone holding the JSON can recompute them.
- **Policy is versioned** (`agent-policy/1.0.0`) and the version is written to
  every audit record.
- **Spending limits live in the agent policy.** The contract accepts any
  amount the buyer funds; the agent refuses to request releases above
  `maxAmountPerTask` or beyond `maxTotalRequested`. This is a limit on the
  agent's own behaviour, not a substitute for the buyer's approval.
- **The budget is derived from the chain.** `loadLedgerFromChain` rebuilds the
  ledger from escrows whose `evidenceHash` is set and whose agent is this key,
  so starting a new process does not reset the cumulative cap.

## Future LLM integration (not implemented)

An LLM may later *draft* an `Evidence` object (e.g. read a deliverable and fill
in `checks`). Its output is treated exactly like any other untrusted input:
strict schema, unknown keys rejected, then the deterministic rules above. The
LLM never holds a key and never decides authorization. Tests make no AI calls.
