/**
 * Read-only: shows the configured Aevum Testnet deployment and, optionally,
 * one escrow. No key needed, nothing is signed.
 *   npm run status            npm run status -- 1
 *
 * The address comes from ESCROW_ADDRESS, or from deployments/aevum-testnet.json
 * (written by `npm run deploy:aevum`) when the variable is not set.
 */
import { existsSync, readFileSync } from "node:fs";
import { formatUnits, getAddress, isAddress } from "viem";
import { AEVUM_TESTNET_CHAIN_ID, TUSD8_ADDRESS, explorerAddressUrl } from "../src/config.ts";
import { createEscrowReader } from "../src/escrow-client.ts";
import { aevumPublicClient, preflight, readAddress } from "../src/testnet.ts";

const DEPLOYMENT_FILE = "deployments/aevum-testnet.json";

/** ESCROW_ADDRESS wins; otherwise the record written by the deploy script. */
function configuredAddress(): string | undefined {
  const fromEnv = process.env.ESCROW_ADDRESS?.trim();
  if (fromEnv) return fromEnv;
  if (!existsSync(DEPLOYMENT_FILE)) return undefined;
  const record = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8")) as { address?: string; chainId?: number };
  if (record.chainId !== AEVUM_TESTNET_CHAIN_ID) {
    throw new Error(`${DEPLOYMENT_FILE} is for chain ${record.chainId}, not ${AEVUM_TESTNET_CHAIN_ID}`);
  }
  console.log(`ESCROW_ADDRESS not set, using ${DEPLOYMENT_FILE}`);
  return record.address;
}

async function main(): Promise<void> {
  const publicClient = aevumPublicClient();
  const report = await preflight(publicClient);
  console.log(`Aevum Testnet chain ${report.chainId} OK, block ${report.blockNumber}; tUSD8 ${TUSD8_ADDRESS}`);

  const configured = configuredAddress();
  if (!configured) {
    console.log("No deployment configured: set ESCROW_ADDRESS or deploy first (docs/deployment-checklist.md).");
    return;
  }
  if (!isAddress(configured, { strict: false })) throw new Error("The configured escrow address is not a valid 0x address.");
  const escrowAddress = process.env.ESCROW_ADDRESS?.trim() ? readAddress("ESCROW_ADDRESS") : getAddress(configured);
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
