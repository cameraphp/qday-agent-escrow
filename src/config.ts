import { defineChain, type Address } from "viem";

/**
 * Official QDay Aevum Testnet values. Do not edit these to point at another
 * network: every signing path checks the live chain ID against
 * AEVUM_TESTNET_CHAIN_ID before it signs anything.
 */
export const AEVUM_TESTNET_CHAIN_ID = 44005;
export const AEVUM_TESTNET_RPC_URL = "https://rpc-test.qday.info";
export const AEVUM_TESTNET_EXPLORER_URL = "https://explorer-test.qday.info";
export const TUSD8_ADDRESS: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
/** Read from the token contract on Aevum Testnet (`decimals()` returned 6). */
export const TUSD8_DECIMALS = 6;

/** Hardhat's in-process simulated network, used only for local tests/demo. */
export const LOCAL_HARDHAT_CHAIN_ID = 31337;

export const aevumTestnet = defineChain({
  id: AEVUM_TESTNET_CHAIN_ID,
  name: "QDay Aevum Testnet",
  // Display-only label for the gas token; never used in any safety check.
  nativeCurrency: { name: "QDay", symbol: "QDAY", decimals: 18 },
  rpcUrls: { default: { http: [AEVUM_TESTNET_RPC_URL] } },
  blockExplorers: { default: { name: "QDay Explorer", url: AEVUM_TESTNET_EXPLORER_URL } },
  testnet: true,
});

export function explorerTxUrl(txHash: string): string {
  return `${AEVUM_TESTNET_EXPLORER_URL}/tx/${txHash}`;
}

export function explorerAddressUrl(address: string): string {
  return `${AEVUM_TESTNET_EXPLORER_URL}/address/${address}`;
}

export class WrongChainError extends Error {
  constructor(expected: number, actual: number) {
    super(`Refusing to continue: connected to chain ${actual}, expected ${expected}.`);
    this.name = "WrongChainError";
  }
}

/** Throws unless the RPC reports exactly `expected`. Call before every signature. */
export async function assertChainId(
  client: { getChainId: () => Promise<number> },
  expected: number,
): Promise<void> {
  const actual = await client.getChainId();
  if (actual !== expected) throw new WrongChainError(expected, actual);
}
