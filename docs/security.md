# Security notes

**Status: hackathon prototype, not audited, testnet only. Do not use with real funds.**

## Core property

> The agent may evaluate evidence and request a release, but it can never
> approve or release funds without explicit buyer approval.

How it is enforced, layer by layer:

| Layer | Mechanism | Test |
|---|---|---|
| Contract | `approveRelease`, `rejectRelease` and `refund` require `msg.sender == buyer` | `test/AgentEscrow.test.ts` "buyer-only release approval", "buyer can reject a bad release request" |
| Contract | `requestRelease` and `rejectRelease` move no tokens | "records the evidence hash and moves no tokens" |
| Contract | ABI has exactly 5 state-changing functions, no admin | "exposes no admin or withdrawal function" |
| Client | Agent receives `AgentActions`, which only has `requestRelease` | `test/agent-service.test.ts` |
| Policy | Decision type is `"HOLD" \| "REQUEST_RELEASE"` | `test/agent.test.ts` |

## Threats considered

| Threat | Mitigation |
|---|---|
| Agent key compromised | Attacker can only move a Funded escrow to ReleaseRequested. Buyer still decides: `rejectRelease` returns it to Funded, and `refund` recovers the funds after the deadline. |
| Agent files a garbage request to freeze the escrow | `rejectRelease` is buyer-only, moves no tokens and clears the evidence hash, so the agent can request again and the normal flow continues. |
| Agent resubmits the same hash after a rejection | Allowed on purpose: the agent may re-file the identical hash and the buyer may reject it again. A rejection is not a ban. What it does guarantee is that the buyer is not bound to a hash they refused, and that the earlier hash cannot approve a later request. |
| Agent tricked by crafted evidence (prompt-injection style fields such as `"approve": true`) | Strict schema; unknown keys → `MALFORMED_EVIDENCE` → HOLD. Even a wrong REQUEST_RELEASE still needs the buyer. |
| Buyer approves something other than what they reviewed | `approveRelease(id, expectedEvidenceHash)` reverts on mismatch. |
| Replay of a task / double payment | `taskHashUsed` makes a task hash single-use forever; strict status checks (`InvalidStatus`) on every transition; agent ledger rejects duplicates off-chain too. |
| Agent over-spends | Per-task cap and cumulative budget in the policy. |
| Token returns `false`, reverts, or returns nothing | `_callToken` checks call success, return data, and code presence; any failure reverts with `TokenTransferFailed` and the whole tx rolls back. |
| Fee-on-transfer token underfunds escrow | Balance-delta check on funding → `UnexpectedFundingAmount`. |
| Re-entrancy | Checks-effects-interactions: status is updated before the token call. The only external call target is the immutable token. |
| Funds locked by a typo in the deadline | `MAX_DURATION = 90 days`. |
| Signing on the wrong network | `assertChainId(…, 44005)` before every write and again immediately before deployment. |
| Leaking private data | On-chain: hashes only. Audit log: allowlisted fields (hashes, codes, tx hashes); extra fields are dropped. Keys read from env only, never printed or written. |

## Deliberate non-features

- No owner, admin, pause, upgrade, or "rescue tokens" function.
- No arbitrary external calls, no `delegatecall`, no ETH handling.
- No dispute resolution or arbitration (see limitations in README).

## Known limitations

- **Seller protection is weak by design.** The buyer can decline and refund
  after the deadline even if the work was delivered. This prototype protects
  the buyer from the agent; it is not a two-sided marketplace.
- **The ledger is rebuilt from the chain, with one gap.** `runAgent` calls
  `loadLedgerFromChain` unless a caller injects a ledger (a testing seam), and
  the demo never injects one. The loader counts escrows whose `evidenceHash` is
  set and whose agent is this key: `ReleaseRequested`, `Released`, and
  `Refunded` **after** a request. A request that ends in a refund therefore
  keeps consuming budget permanently. That errs on the safe side, but it is a
  choice, not an accident. The scan is linear in `escrowCount`; a production
  agent would index `ReleaseRequested` events.
- The policy checks structured claims (`checks: {tests_passed: true}`); it does
  not independently verify the deliverable behind `deliverableHash`.
- Only refund is time-gated; approving after the deadline is allowed until
  someone refunds.
- **Roles are not forced to be pairwise distinct** beyond the two checks in
  `_validateCreate` (`seller != buyer`, `agent != seller`). `buyer == agent` is
  permitted: the same account would request and then approve, but it would be
  spending its own funds and gains no authority it did not already have, so
  there is no third-party impact. The demo and the deployment checklist use
  three separate accounts.
- **Tokens sent straight to the contract** (a plain `transfer`, not
  `createEscrow`) are stuck: there is no rescue function, by design, because
  any rescue path would be an admin withdrawal capability. The deployment
  checklist requires the escrow address to be published, so a mistaken transfer
  is at least visible on the explorer.
- **Task hashes are global and unsalted.** `taskHashUsed` is keyed only on the
  hash, so anyone can front-run a pending `createEscrow` with the same hash
  (costing one base unit) and make the original revert with `DuplicateTaskHash`.
  Because the task fields are public in `EscrowCreated` and the demo's title and
  id are predictable, a low-entropy task hash can also be confirmed by guessing.
  A production version would key on `(buyer, taskHash)` and add a random salt.
- **Duplicate JSON keys** in untrusted input follow `JSON.parse` semantics: the
  last value wins, so `{"tests_passed":false,"tests_passed":true}` validates as
  `true`. The buyer should review the canonical form, not the raw text.
- **Payouts are not balance-checked**, only funding is. A token that returns
  `true` while moving nothing would mark the escrow `Released` with the seller
  unpaid, and a rebasing token could leave the contract short. This assumes a
  standard token; tUSD8 was checked for symbol and decimals, not audited.
- **The client role split is defence in depth, not the boundary.** Anyone
  holding the agent key can call `approveRelease` directly with viem; the
  contract rejects it with `NotBuyer`. The `AgentActions` handle exists so the
  agent process has no code path that even tries.
- Dev-dependency advisory: `npm audit` reports a zod advisory
  (GHSA-mrhx-c7xc-m3w5) through Hardhat 3's config validation. It affects
  local tooling only, not the contract or runtime client; the only automatic
  fix downgrades to Hardhat 2.
