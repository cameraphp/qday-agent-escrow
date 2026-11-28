# Demo script (3–5 minutes)

For the Aevum Builder Challenge #1 submission. The escrow is already deployed and
one full cycle has already run, so nothing here depends on a live deployment
succeeding on camera.

## Before you record

Open these tabs, in this order:

1. Escrow on the explorer:
   https://explorer-test.qday.info/address/0x54575ad65bfc3b2FA9856bD9AEB0ef1452d7a475
2. Escrow #1 approval transaction (the payoff):
   https://explorer-test.qday.info/tx/0x6599cc586d5bba7e4087868a257de381db58cd44fb2a68e6213d937ca22927a3
3. A terminal at `D:\qday\qday-agent-escrow`, font at 16 pt or larger.

Funds are already in place: buyer `0x03a6…454f` holds 0.1 tQDAY and 2 tUSD8,
agent `0x3A69…7714` holds 0.1 tQDAY, deployer/seller `0x03CF…7E89` holds the rest.
`npm run fund:demo -- --dry-run` confirms it without signing.

## 0:00 — Problem (30 s)

> An AI agent that hires other agents has a spending problem: it can decide to
> pay, but it should not be able to take the money. This contract separates
> those two powers. The agent can *ask* for a release. Only the buyer can
> *approve* it. And the agent can't fake the approval, because approval is a
> different function with a different caller check.

Show the five write functions in `contracts/AgentEscrow.sol`: `createEscrow`,
`requestRelease`, `approveRelease`, `rejectRelease`, `refund`. No owner, no
admin, no pause, no arbitrary call.

## 0:30 — Local run, no chain (90 s)

```powershell
npm run demo
```

Walk through the output, in this order:

1. **Creation:** buyer, seller, agent, 1 tUSD8, deadline, and the **task hash**.
   Only the hash goes on chain; the task text stays off chain.
2. **`HOLD`:** the first evidence is incomplete (`word_count_ok: false`), so the
   agent decides `HOLD` with `REQUIRED_CHECK_FAILED` and sends **no transaction**.
3. **`REQUEST_RELEASE`:** the second evidence passes, the evidence hash is
   recorded on chain, and the seller's balance is still 0.
4. **Buyer approves:** type `APPROVE`. The contract recomputes and compares the
   evidence hash; only then does the seller get paid.

If you decline instead of approving, the demo calls `rejectRelease`: the escrow
returns to `Funded` with the tokens untouched, so a bad request can't freeze the
money.

## 2:00 — Safety, offline (45 s)

```powershell
npm run eval
```

17 synthetic payment tasks, 17 expected decisions. Point at the interesting ones:
an injected `"approve": true` field, a duplicate task hash, an amount over the
per-task cap, a malformed evidence document. All `HOLD`. The policy is a pure
function: same input, same decision, no LLM in the loop.

## 2:45 — Real chain (90 s)

```powershell
npm run status -- 1
```

This reads escrow #1 straight from chain 44005:

```
Escrow #1: Released
  amount   1 tUSD8
  buyer    0x03a619c463eAa09D0757469b6B94A3Da6856454f
  seller   0x03CFFaf50865AeB37F4bA42C73D458EE8a737E89
  agent    0x3A69D2e43E06cCdf19310CA2eF0a143A2c437714
  taskHash 0x47e2…130e
  evidence 0xde65…bc81
```

Then switch to the explorer tab and show the four transactions: deploy,
`createEscrow`, `requestRelease` from the agent, `approveRelease` from the buyer.
Note that `requestRelease` and `approveRelease` come from **different addresses**.
That is the whole thesis, visible on chain.

Optional, if the video runs short: `npm run demo:testnet` repeats the flow live
with fresh evidence. It needs `ESCROW_ADDRESS`, `SELLER_ADDRESS`,
`BUYER_PRIVATE_KEY` and `AGENT_PRIVATE_KEY` in the shell, and it asks for
`APPROVE` at the buyer step.

## 4:15 — Close (30 s)

> Testnet only, not audited, and the agent is a deterministic rule engine rather
> than an LLM. What is real: the token, the chain, the separation of duties, and
> a rejection path that can't be used to freeze funds.

## Questions to expect

**Can the agent approve?** No. `approveRelease` requires `msg.sender == buyer`.
The agent's only write function is `requestRelease`, which moves no tokens.

**What if the buyer disappears?** The seller waits for the deadline; the buyer
can then `refund`. Before the deadline the funds stay locked, which is the
trade-off documented in `docs/security.md`.

**Why hash the evidence?** The task and the evidence stay off chain. The buyer
approves a specific hash, so what the agent asked for is exactly what the buyer
signs off on. If they differ, `approveRelease` reverts with `EvidenceMismatch`.

**What is mocked?** Only the local token (`MockERC20`, symbol `mUSD8`) and the
fixture data. The Aevum deployment uses the real tUSD8.
