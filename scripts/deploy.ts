/**
 * Deploys AgentEscrow(tUSD8) to QDay Aevum Testnet.
 *
 *   npm run deploy:check   -> read-only preflight + gas estimate (no signature)
 *   npm run deploy:aevum   -> same checks, then signs and broadcasts
 *
 * Requires DEPLOYER_PRIVATE_KEY in the current shell session for a DEDICATED
 * TESTNET-ONLY wallet. See docs/deployment-checklist.md. The key is never
 * printed or written to disk.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { encodeDeployData, formatEther, getAddress, type Hex } from "viem";
import { agentEscrowAbi } from "../src/abi.ts";
import { AEVUM_TESTNET_CHAIN_ID, AEVUM_TESTNET_RPC_URL, TUSD8_ADDRESS, assertChainId, explorerAddressUrl, explorerTxUrl } from "../src/config.ts";
import { aevumPublicClient, aevumWallet, preflight } from "../src/testnet.ts";

const broadcast = process.argv.includes("--broadcast");
const ARTIFACT = "artifacts/contracts/AgentEscrow.sol/AgentEscrow.json";

function step(n: number, text: string): void {
  console.log(`[${n}] ${text}`);
}

async function main(): Promise<void> {
  console.log(`AgentEscrow deployment to QDay Aevum Testnet (${broadcast ? "BROADCAST" : "dry run"})\n`);
  const publicClient = aevumPublicClient();

  step(1, `RPC ${AEVUM_TESTNET_RPC_URL}`);
  const report = await preflight(publicClient);
  step(2, `Chain ID ${report.chainId} confirmed (expected ${AEVUM_TESTNET_CHAIN_ID}); latest block ${report.blockNumber}`);
  step(3, `tUSD8 ${TUSD8_ADDRESS}: symbol ${report.tokenSymbol}, ${report.tokenDecimals} decimals`);

  if (!existsSync(ARTIFACT)) throw new Error("Contract not compiled. Run `npm run contract:compile` first.");
  const bytecode = JSON.parse(readFileSync(ARTIFACT, "utf8")).bytecode as Hex;
  step(4, `Artifact ${ARTIFACT} (${(bytecode.length - 2) / 2} bytes of init code)`);

  if (!process.env.DEPLOYER_PRIVATE_KEY) {
    step(5, "DEPLOYER_PRIVATE_KEY not set: stopping before any signature. Nothing was deployed.");
    return;
  }
  const wallet = aevumWallet("DEPLOYER_PRIVATE_KEY");
  const balance = await publicClient.getBalance({ address: wallet.account.address });
  step(5, `Deployer ${wallet.account.address}, native balance ${formatEther(balance)}`);
  if (balance === 0n) throw new Error("Deployer has no gas balance on Aevum Testnet. Fund it from the official faucet.");

  const data = encodeDeployData({ abi: agentEscrowAbi, bytecode, args: [TUSD8_ADDRESS] });
  const gas = await publicClient.estimateGas({ account: wallet.account, data });
  step(6, `Estimated deployment gas: ${gas}`);

  if (!broadcast) {
    step(7, "Dry run complete. Re-run with `npm run deploy:aevum` to sign and broadcast.");
    return;
  }

  // Re-check immediately before signing: the RPC must still report 44005.
  await assertChainId(publicClient, AEVUM_TESTNET_CHAIN_ID);
  step(7, "Chain ID re-checked immediately before signing: 44005");
  const hash = await wallet.deployContract({ abi: agentEscrowAbi, bytecode, args: [TUSD8_ADDRESS] });
  console.log(`    tx: ${explorerTxUrl(hash)}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`Deployment ${hash} failed`);

  const address = getAddress(receipt.contractAddress);
  const token = await publicClient.readContract({ address, abi: agentEscrowAbi, functionName: "token" });
  if (getAddress(token) !== getAddress(TUSD8_ADDRESS)) throw new Error(`Deployed escrow points at ${token}, not tUSD8`);
  step(8, `Deployed AgentEscrow at ${address} (block ${receipt.blockNumber}); token() verified as tUSD8`);
  console.log(`    ${explorerAddressUrl(address)}`);

  mkdirSync("deployments", { recursive: true });
  const record = {
    network: "qday-aevum-testnet",
    chainId: AEVUM_TESTNET_CHAIN_ID,
    contract: "AgentEscrow",
    address,
    token: TUSD8_ADDRESS,
    txHash: hash,
    blockNumber: receipt.blockNumber.toString(),
    deployer: wallet.account.address,
    deployedAt: new Date().toISOString(),
  };
  writeFileSync("deployments/aevum-testnet.json", JSON.stringify(record, null, 2) + "\n");
  console.log(`\nWrote deployments/aevum-testnet.json. Set ESCROW_ADDRESS=${address} in .env for the testnet demo.`);
}

main().catch((error: unknown) => {
  console.error(`\nDeployment aborted: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
