# Deployment checklist — QDay Aevum Testnet

Testnet only. Never use a mainnet wallet, real funds, a seed phrase, or a key
that has ever held real value. Do not paste a key into any file in this repo.

## Before you sign anything

- [ ] **Gas from the official faucet:** <https://faucet.qday.info/en>. It pays
      5 tQDAY per claim, once every 24 h per address, and it sends the
      transaction for you, so the wallet needs no gas to claim. Deployment costs
      about **0.001 tQDAY** (956,368 gas at 1 gwei), so one claim covers the
      whole hackathon. The same page has a **tUSD8** tab for the buyer wallet.
- [ ] **Faucet anti-abuse rule:** the recipient must already hold about
      `0.0001 ETH`, or `1 USDT`, or `1 USDC` **on Ethereum mainnet**. A brand-new
      throwaway address is rejected. Fund the address you plan to use, or reuse
      one that already has a small mainnet balance.
- [ ] **Minimum viable set:** two keys and one address are enough. The deployer
      can also be the buyer (it needs gas **and** tUSD8); the agent needs gas
      only; `SELLER_ADDRESS` can be any address you control and needs no key.
      Using three distinct accounts is clearer in the demo.
- [ ] **Dedicated testnet-only wallet.** Created only for this hackathon; holds
      only faucet gas and tUSD8. Its key is not stored in the repo, `.env`,
      shell history files or screenshots.
- [ ] **Chain ID is `44005`.** Verify it yourself first:
      ```powershell
      Invoke-RestMethod -Method Post -Uri https://rpc-test.qday.info -ContentType 'application/json' `
        -Body '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}'
      # result must be 0xabe5 (= 44005)
      ```
      The scripts also check this automatically and abort on any other value,
      once at preflight and again immediately before signing.
- [ ] **Official endpoints only:** RPC `https://rpc-test.qday.info`, explorer
      `https://explorer-test.qday.info`.
- [ ] **tUSD8 address is `0x456569838f1d43009A91ebA4263147Afd7233483`**
      (preflight checks it has code and reports 6 decimals).
- [ ] If you use a browser wallet at any point, its network panel shows chain
      ID 44005 before you confirm.
- [ ] Tests pass locally: `npm test`.
- [ ] Contract compiled from a clean tree: `npm run contract:compile`.
- [ ] Deployer has testnet gas (`npm run deploy:check` prints the balance).

## Deploy

```powershell
cd D:\qday\qday-agent-escrow
npm run contract:compile

# Key only in this session's memory, typed masked (works in Windows PowerShell 5.1 and 7):
$env:DEPLOYER_PRIVATE_KEY = [System.Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Testnet-only deployer key")).Password

npm run deploy:check     # preflight + gas estimate, NO signature
npm run deploy:aevum     # re-checks chain 44005, then signs and broadcasts

Remove-Item Env:DEPLOYER_PRIVATE_KEY
```

`deploy:aevum` prints the explorer links, verifies on-chain that `token()` is
tUSD8, and writes `deployments/aevum-testnet.json`.

## After deploying

- [ ] Open the printed explorer link and confirm the contract and creation tx.
- [ ] Put the address in `.env` as `ESCROW_ADDRESS=0x...` (public value).
- [ ] `npm run status` shows `token() ... (tUSD8 ✓)` and `escrowCount 0`.
- [ ] Commit `deployments/aevum-testnet.json` (addresses and tx hash only).
- [ ] Update the README "Deployment" section with the real address. Do not
      write an address there that was not actually deployed.

## Testnet demo

```powershell
# buyer needs tUSD8 + gas, agent needs gas
$env:BUYER_PRIVATE_KEY = [System.Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Testnet-only buyer key")).Password
$env:AGENT_PRIVATE_KEY = [System.Net.NetworkCredential]::new("", (Read-Host -AsSecureString "Testnet-only agent key")).Password
$env:SELLER_ADDRESS = "0x..."   # differs from buyer and agent
npm run demo:testnet
Remove-Item Env:BUYER_PRIVATE_KEY, Env:AGENT_PRIVATE_KEY
```

## Result (2026-11-28)

Executed end to end on QDay Aevum Testnet.

| | |
|---|---|
| AgentEscrow | `0x54575ad65bfc3b2FA9856bD9AEB0ef1452d7a475` |
| Creation tx | `0x9f17d24bb629683b5bba9c8daaadd4a42b5727a0abbe13a86adeafa03dbb51e0` |
| Block | `4353219` |
| Deployer | `0x03CFFaf50865AeB37F4bA42C73D458EE8a737E89` |
| Gas used | 956,368 at 1 gwei (~0.00096 tQDAY) |

Notes from the real run:

- The web faucet was returning Cloudflare 504s that afternoon, so the 1 tQDAY +
  5 tUSD8 claim came from the Discord `/faucet` command instead. Same result,
  no Ethereum mainnet balance required.
- `npm run status` now falls back to `deployments/aevum-testnet.json` when
  `ESCROW_ADDRESS` is not set, so the `.env` step above is optional.
- `npm run fund:demo` funds the buyer and agent from the deployer in one command
  (0.1 tQDAY each, 2 tUSD8 to the buyer) and refuses to double-fund.
- The explorer's source verifier is still down, so the contract is not
  source-verified. The README links the exact commit instead.
