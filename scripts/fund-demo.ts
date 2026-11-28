/**
 * Funds the two wallets the testnet demo needs, from the deployer wallet.
 *
 *   npm run fund:demo          -> with DEPLOYER_PRIVATE_KEY: sends the funds
 *   npm run fund:demo -- --dry-run -> balances and the plan, no signature
 *
 * Sends, from the deployer to each address:
 *   - FUND_TQDAY (default 0.1) tQDAY to the buyer, for gas
 *   - FUND_TQDAY (default 0.1) tQDAY to the agent, for gas
 *   - FUND_TUSD8 (default 2) tUSD8 to the buyer, to fund the escrow
 *
 * Needs, in this shell session only:
 *   DEPLOYER_PRIVATE_KEY  the wallet that deployed the escrow
 *   BUYER_ADDRESS         public address of the buyer account
 *   AGENT_ADDRESS         public address of the agent account
 *
 * With `--dry-run`, or without DEPLOYER_PRIVATE_KEY, it only prints the plan and
 * the balances; DEPLOYER_ADDRESS then stands in for the wallet, or the deployer
 * recorded in deployments/aevum-testnet.json if the variable is not set.
 *
 * The seller needs nothing: it only receives tUSD8 and never signs.
 */
import { existsSync, readFileSync } from "node:fs";
import { erc20Abi, formatEther, formatUnits, getAddress, isAddress, parseEther, parseUnits, type Address, type Hash } from "viem";
import { TUSD8_ADDRESS, explorerTxUrl } from "../src/config.ts";
import { aevumPublicClient, aevumWallet, preflight, readAddress } from "../src/testnet.ts";

const dryRun = process.argv.includes("--dry-run");
const DEPLOYMENT_FILE = "deployments/aevum-testnet.json";

/** DEPLOYER_ADDRESS, or the deployer written by `npm run deploy:aevum`. */
function deployerAddress(): Address {
  if (process.env.DEPLOYER_ADDRESS?.trim()) return readAddress("DEPLOYER_ADDRESS");
  if (!existsSync(DEPLOYMENT_FILE)) {
    throw new Error("Set DEPLOYER_ADDRESS (or run the deploy first): no deployment record to read the deployer from.");
  }
  const record = JSON.parse(readFileSync(DEPLOYMENT_FILE, "utf8")) as { deployer?: string };
  if (!record.deployer) throw new Error(`${DEPLOYMENT_FILE} has no deployer field.`);
  if (!isAddress(record.deployer, { strict: false })) throw new Error(`${DEPLOYMENT_FILE} has an invalid deployer address.`);
  return getAddress(record.deployer);
}

async function main(): Promise<void> {
  const publicClient = aevumPublicClient();
  const report = await preflight(publicClient);
  console.log(`Aevum Testnet chain ${report.chainId} OK, block ${report.blockNumber}; tUSD8 ${TUSD8_ADDRESS}\n`);

  const buyer = readAddress("BUYER_ADDRESS");
  const agent = readAddress("AGENT_ADDRESS");
  if (buyer === agent) throw new Error("BUYER_ADDRESS and AGENT_ADDRESS must be different accounts.");

  const tqday = parseEther(process.env.FUND_TQDAY ?? "0.1");
  const tusd8 = parseUnits(process.env.FUND_TUSD8 ?? "2", report.tokenDecimals);

  if (dryRun || !process.env.DEPLOYER_PRIVATE_KEY) {
    if (!dryRun) console.log("DEPLOYER_PRIVATE_KEY not set: showing the plan only, nothing was sent.\n");
    const holder = deployerAddress();
    const [native, token] = await Promise.all([
      publicClient.getBalance({ address: holder }),
      publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [holder] }),
    ]);
    console.log(`Deployer ${holder}`);
    console.log(`  holds ${formatEther(native)} tQDAY and ${formatUnits(token, report.tokenDecimals)} ${report.tokenSymbol}`);
    console.log(`\nPlan: ${formatEther(tqday)} tQDAY -> buyer ${buyer}`);
    console.log(`      ${formatEther(tqday)} tQDAY -> agent ${agent}`);
    console.log(`      ${formatUnits(tusd8, report.tokenDecimals)} ${report.tokenSymbol} -> buyer ${buyer}`);
    const needed = tqday * 2n;
    if (native < needed) throw new Error(`Deployer holds ${formatEther(native)} tQDAY, needs at least ${formatEther(needed)} plus gas.`);
    if (token < tusd8) throw new Error(`Deployer holds ${formatUnits(token, report.tokenDecimals)} ${report.tokenSymbol}, needs ${formatUnits(tusd8, report.tokenDecimals)}.`);
    console.log("\nBalances are enough. Set DEPLOYER_PRIVATE_KEY to send.");
    return;
  }

  const wallet = aevumWallet("DEPLOYER_PRIVATE_KEY");
  const from = wallet.account.address;
  if (buyer === from || agent === from) throw new Error("The deployer must be a different account from the buyer and the agent.");

  const [native, token] = await Promise.all([
    publicClient.getBalance({ address: from }),
    publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [from] }),
  ]);
  console.log(`Deployer ${from}`);
  console.log(`  holds ${formatEther(native)} tQDAY and ${formatUnits(token, report.tokenDecimals)} ${report.tokenSymbol}`);
  if (native < tqday * 2n) throw new Error(`Deployer holds ${formatEther(native)} tQDAY, needs at least ${formatEther(tqday * 2n)} plus gas.`);
  if (token < tusd8) throw new Error(`Deployer holds ${formatUnits(token, report.tokenDecimals)} ${report.tokenSymbol}, needs ${formatUnits(tusd8, report.tokenDecimals)}.`);

  const [buyerNative, buyerToken, agentNative] = await Promise.all([
    publicClient.getBalance({ address: buyer }),
    publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [buyer] }),
    publicClient.getBalance({ address: agent }),
  ]);
  if (buyerNative >= tqday && agentNative >= tqday && buyerToken >= tusd8) {
    console.log("\nBuyer and agent already hold at least the target amounts: nothing to send.");
    return;
  }

  async function wait(hash: Hash, label: string): Promise<void> {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`${label} failed: ${hash}`);
    console.log(`  ${label}: block ${receipt.blockNumber}  ${explorerTxUrl(hash)}`);
  }

  console.log("\nSending:");
  await wait(await wallet.sendTransaction({ to: buyer, value: tqday }), `gas -> buyer (${formatEther(tqday)} tQDAY)`);
  await wait(await wallet.sendTransaction({ to: agent, value: tqday }), `gas -> agent (${formatEther(tqday)} tQDAY)`);
  await wait(
    await wallet.writeContract({
      address: TUSD8_ADDRESS,
      abi: erc20Abi,
      functionName: "transfer",
      args: [buyer, tusd8],
    }),
    `${formatUnits(tusd8, report.tokenDecimals)} ${report.tokenSymbol} -> buyer`,
  );

  console.log("\nAfter:");
  const rows: Array<[string, Address]> = [["buyer", buyer], ["agent", agent], ["deployer", from]];
  for (const [label, address] of rows) {
    const [n, t] = await Promise.all([
      publicClient.getBalance({ address }),
      publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    ]);
    console.log(`  ${label.padEnd(8)} ${address}  ${formatEther(n)} tQDAY  ${formatUnits(t, report.tokenDecimals)} ${report.tokenSymbol}`);
  }
  console.log("\nNext: npm run demo:testnet");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
