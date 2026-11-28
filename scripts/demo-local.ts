/**
 * LOCAL MOCK demo: Hardhat in-process chain + MockERC20 ("Mock tUSD8 (LOCAL
 * MOCK)"). Nothing is deployed anywhere; this is NOT an Aevum deployment.
 *
 *   npm run demo                                   (interactive buyer approval)
 *   $env:DEMO_AUTO_APPROVE = "1"; npm run demo     (non-interactive)
 */
import { network } from "hardhat";
import { isAddress } from "viem";
import { JsonlAuditSink } from "../src/audit.ts";
import { LOCAL_HARDHAT_CHAIN_ID, explorerAddressUrl } from "../src/config.ts";
import { runDemoFlow, terminalConfirm } from "../src/demo-flow.ts";
import { createAgentActions, createBuyerActions, createEscrowReader } from "../src/escrow-client.ts";

const { viem } = await network.create();
const publicClient = await viem.getPublicClient();
const [buyerWallet, sellerWallet, agentWallet] = await viem.getWalletClients();
if (!buyerWallet || !sellerWallet || !agentWallet) throw new Error("need 3 local accounts");

const token = await viem.deployContract("MockERC20", ["Mock tUSD8 (LOCAL MOCK)", "mUSD8", 6]);
const escrow = await viem.deployContract("AgentEscrow", [token.address]);
await token.write.mint([buyerWallet.account.address, 100_000_000n]);

const target = { publicClient, escrowAddress: escrow.address, expectedChainId: LOCAL_HARDHAT_CHAIN_ID };
const auditPath = "audit/demo-local.jsonl";

await runDemoFlow(
  {
    modeLabel: "LOCAL MOCK (Hardhat in-process chain, mock token — not Aevum)",
    chainId: LOCAL_HARDHAT_CHAIN_ID,
    reader: createEscrowReader(target),
    buyer: createBuyerActions(target, buyerWallet),
    agent: createAgentActions(target, agentWallet),
    seller: sellerWallet.account.address,
    tokenSymbol: "mUSD8 (mock)",
    decimals: 6,
    audit: new JsonlAuditSink(auditPath),
    auditPath,
    now: async () => Number((await publicClient.getBlock()).timestamp),
    txLink: () => null,
    addressLink: () => null,
    confirmBuyer: (question) => terminalConfirm(question, true),
    buyerTxAllowed: true,
  },
  { amount: 25_000_000n, durationSeconds: 3_600 },
);

const deployed = process.env.ESCROW_ADDRESS;
if (deployed && isAddress(deployed)) {
  console.log(`\nConfigured Aevum Testnet deployment (ESCROW_ADDRESS): ${explorerAddressUrl(deployed)}`);
  console.log("Run `npm run demo:testnet` to repeat this flow on Aevum Testnet with real tUSD8.");
} else {
  console.log("\nNo ESCROW_ADDRESS configured: no Aevum Testnet explorer link to show.");
}
