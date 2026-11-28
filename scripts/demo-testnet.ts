/**
 * The same demo flow as `npm run demo`, but on QDay Aevum Testnet with real
 * tUSD8 against a REAL deployment (ESCROW_ADDRESS). Every write re-checks
 * chain ID 44005 before signing.
 *
 * Needs, in this shell session only (dedicated testnet-only wallets):
 *   BUYER_PRIVATE_KEY  holds tUSD8 + gas      AGENT_PRIVATE_KEY  holds gas
 *   SELLER_ADDRESS     any address you control, different from both
 *   ESCROW_ADDRESS     printed by `npm run deploy:aevum`
 * Optional: DEMO_AMOUNT_TUSD8 (default 1), DEMO_DURATION_SECONDS (default 3600).
 */
import { getAddress, parseUnits } from "viem";
import { JsonlAuditSink } from "../src/audit.ts";
import { AEVUM_TESTNET_CHAIN_ID, TUSD8_ADDRESS, explorerAddressUrl, explorerTxUrl } from "../src/config.ts";
import { runDemoFlow, terminalConfirm } from "../src/demo-flow.ts";
import { createAgentActions, createBuyerActions, createEscrowReader } from "../src/escrow-client.ts";
import { aevumPublicClient, aevumWallet, preflight, readAddress } from "../src/testnet.ts";

async function main(): Promise<void> {
  const publicClient = aevumPublicClient();
  const report = await preflight(publicClient); // chain ID 44005 + tUSD8 checks

  const escrowAddress = readAddress("ESCROW_ADDRESS");
  const target = { publicClient, escrowAddress, expectedChainId: AEVUM_TESTNET_CHAIN_ID };
  const reader = createEscrowReader(target);
  if (getAddress(await reader.token()) !== getAddress(TUSD8_ADDRESS)) {
    throw new Error("ESCROW_ADDRESS is not an AgentEscrow bound to tUSD8");
  }

  const buyerWallet = aevumWallet("BUYER_PRIVATE_KEY");
  const agentWallet = aevumWallet("AGENT_PRIVATE_KEY");
  const seller = readAddress("SELLER_ADDRESS");
  const amount = parseUnits(process.env.DEMO_AMOUNT_TUSD8 ?? "1", report.tokenDecimals);
  const balance = await reader.tokenBalance(buyerWallet.account.address);
  if (balance < amount) throw new Error(`Buyer holds ${balance} base units of tUSD8, needs ${amount}`);

  const auditPath = "audit/demo-testnet.jsonl";
  await runDemoFlow(
    {
      modeLabel: `AEVUM TESTNET (chain ${AEVUM_TESTNET_CHAIN_ID}, real tUSD8 — testnet only)`,
      chainId: AEVUM_TESTNET_CHAIN_ID,
      reader,
      buyer: createBuyerActions(target, buyerWallet),
      agent: createAgentActions(target, agentWallet),
      seller,
      tokenSymbol: report.tokenSymbol,
      decimals: report.tokenDecimals,
      audit: new JsonlAuditSink(auditPath),
      auditPath,
      now: async () => Number((await publicClient.getBlock()).timestamp),
      txLink: explorerTxUrl,
      addressLink: explorerAddressUrl,
      // No auto-approve on a real chain: the human step is the point.
      confirmBuyer: (question) => terminalConfirm(question, false),
      // Never sign a buyer transaction on a real chain without a terminal.
      buyerTxAllowed: Boolean(process.stdin.isTTY),
    },
    { amount, durationSeconds: Number(process.env.DEMO_DURATION_SECONDS ?? 3_600) },
  );
}

main().catch((error: unknown) => {
  console.error(`\nDemo aborted: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
