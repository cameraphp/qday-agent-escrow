/**
 * Read-only: shows the configured Aevum Testnet deployment and, optionally,
 * one escrow. No key needed, nothing is signed.
 *   npm run status            npm run status -- 1
 */
import { formatUnits, getAddress } from "viem";
import { AEVUM_TESTNET_CHAIN_ID, TUSD8_ADDRESS, explorerAddressUrl } from "../src/config.ts";
import { createEscrowReader } from "../src/escrow-client.ts";
import { aevumPublicClient, preflight, readAddress } from "../src/testnet.ts";

async function main(): Promise<void> {
  const publicClient = aevumPublicClient();
  const report = await preflight(publicClient);
  console.log(`Aevum Testnet chain ${report.chainId} OK, block ${report.blockNumber}; tUSD8 ${TUSD8_ADDRESS}`);

  if (!process.env.ESCROW_ADDRESS) {
    console.log("ESCROW_ADDRESS is not set: no deployment configured. Deploy first (docs/deployment-checklist.md).");
    return;
  }
  const escrowAddress = readAddress("ESCROW_ADDRESS");
  const code = await publicClient.getCode({ address: escrowAddress });
  if (!code || code === "0x") throw new Error(`No contract at ESCROW_ADDRESS ${escrowAddress} on chain ${AEVUM_TESTNET_CHAIN_ID}`);

  const reader = createEscrowReader({ publicClient, escrowAddress });
  const token = await reader.token();
  console.log(`AgentEscrow ${escrowAddress}  ${explorerAddressUrl(escrowAddress)}`);
  console.log(`token()     ${token} ${getAddress(token) === getAddress(TUSD8_ADDRESS) ? "(tUSD8 ✓)" : "(NOT tUSD8 ✗)"}`);
  console.log(`escrowCount ${await reader.escrowCount()}`);

  const id = process.argv[2];
  if (id) {
    const e = await reader.getEscrow(BigInt(id));
    console.log(`\nEscrow #${id}: ${e.status}`);
    console.log(`  amount   ${formatUnits(e.amount, report.tokenDecimals)} ${report.tokenSymbol}`);
    console.log(`  buyer    ${e.buyer}\n  seller   ${e.seller}\n  agent    ${e.agent}`);
    console.log(`  deadline ${new Date(Number(e.deadline) * 1000).toISOString()}`);
    console.log(`  taskHash ${e.taskHash}\n  evidence ${e.evidenceHash}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
