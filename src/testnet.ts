/**
 * Shared helpers for talking to the real QDay Aevum Testnet.
 * Private keys are read from the process environment only, never printed,
 * never written to disk, and only for a dedicated testnet-only wallet.
 */
import { createPublicClient, createWalletClient, erc20Abi, getAddress, http, isAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { AEVUM_TESTNET_CHAIN_ID, TUSD8_ADDRESS, TUSD8_DECIMALS, aevumTestnet, assertChainId } from "./config.ts";

export function aevumPublicClient() {
  return createPublicClient({ chain: aevumTestnet, transport: http() });
}

export function aevumWallet(envName: string) {
  const account = privateKeyToAccount(readKey(envName));
  return createWalletClient({ account, chain: aevumTestnet, transport: http() });
}

/** Reads a 32-byte hex key from the environment without echoing it in errors. */
export function readKey(envName: string): `0x${string}` {
  const raw = process.env[envName]?.trim();
  if (!raw) throw new Error(`${envName} is not set. Set it in this shell session only (see docs/deployment-checklist.md).`);
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`${envName} is not a 32-byte hex private key (value not shown).`);
  return key as `0x${string}`;
}

export function readAddress(envName: string): Address {
  const raw = process.env[envName]?.trim();
  if (!raw || !isAddress(raw, { strict: false })) throw new Error(`${envName} must be set to a valid 0x address.`);
  return getAddress(raw);
}

export interface PreflightReport {
  chainId: number;
  blockNumber: bigint;
  tokenSymbol: string;
  tokenDecimals: number;
}

/**
 * Verifies we are on Aevum Testnet (chain ID 44005) and that tUSD8 is the
 * expected contract. Throws on any mismatch. Run before every signature.
 */
export async function preflight(publicClient = aevumPublicClient()): Promise<PreflightReport> {
  await assertChainId(publicClient, AEVUM_TESTNET_CHAIN_ID);
  const code = await publicClient.getCode({ address: TUSD8_ADDRESS });
  if (!code || code === "0x") throw new Error(`No contract code at tUSD8 address ${TUSD8_ADDRESS}`);
  const [symbol, decimals, blockNumber] = await Promise.all([
    publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "symbol" }),
    publicClient.readContract({ address: TUSD8_ADDRESS, abi: erc20Abi, functionName: "decimals" }),
    publicClient.getBlockNumber(),
  ]);
  if (decimals !== TUSD8_DECIMALS) throw new Error(`tUSD8 reports ${decimals} decimals, expected ${TUSD8_DECIMALS}`);
  return { chainId: AEVUM_TESTNET_CHAIN_ID, blockNumber, tokenSymbol: symbol, tokenDecimals: decimals };
}
