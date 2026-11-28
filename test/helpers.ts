import assert from "node:assert/strict";
import { network } from "hardhat";
import { BaseError, ContractFunctionRevertedError, keccak256, stringToHex, type Hex } from "viem";

export const MICRO = 1_000_000n; // 6 decimals, like tUSD8
export const ONE_HOUR = 3_600n;

/** Mirrors MockERC20.FailureMode. */
export const FailureMode = { None: 0, ReturnFalse: 1, Revert: 2, NoReturnValue: 3, TakeFee: 4 } as const;

/** Mirrors AgentEscrow.Status. */
export const Status = { None: 0, Funded: 1, ReleaseRequested: 2, Released: 3, Refunded: 4 } as const;

export function hashOf(label: string): Hex {
  return keccak256(stringToHex(label));
}

/** Fresh in-process chain with a LOCAL MOCK token and an escrow bound to it. */
export async function deployFixture() {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const testClient = await viem.getTestClient();
  const [buyer, seller, agent, stranger] = await viem.getWalletClients();
  if (!buyer || !seller || !agent || !stranger) throw new Error("expected at least 4 local accounts");

  const token = await viem.deployContract("MockERC20", ["Mock tUSD8 (LOCAL MOCK)", "mUSD8", 6]);
  const escrow = await viem.deployContract("AgentEscrow", [token.address]);
  await token.write.mint([buyer.account.address, 1_000n * MICRO]);

  async function now(): Promise<bigint> {
    return (await publicClient.getBlock()).timestamp;
  }

  async function increaseTime(seconds: bigint): Promise<void> {
    await testClient.increaseTime({ seconds: Number(seconds) });
    await testClient.mine({ blocks: 1 });
  }

  /** Buyer approves and creates a funded escrow. Returns its id and params. */
  async function createFunded(opts: { amount?: bigint; taskLabel?: string; duration?: bigint } = {}) {
    const amount = opts.amount ?? 25n * MICRO;
    const taskHash = hashOf(opts.taskLabel ?? `task-${Math.random()}`);
    const deadline = (await now()) + (opts.duration ?? ONE_HOUR);
    await token.write.approve([escrow.address, amount], { account: buyer!.account });
    await escrow.write.createEscrow([seller!.account.address, agent!.account.address, amount, deadline, taskHash], {
      account: buyer!.account,
    });
    const id = await escrow.read.escrowCount();
    return { id, amount, taskHash, deadline };
  }

  return { viem, publicClient, testClient, buyer, seller, agent, stranger, token, escrow, now, increaseTime, createFunded };
}

/** Asserts that `promise` rejects with the given Solidity custom error. */
export async function expectCustomError(promise: Promise<unknown>, errorName: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof BaseError) {
      const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
      if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName) {
        assert.equal(revert.data.errorName, errorName);
        return;
      }
    }
    const message = error instanceof Error ? error.message : String(error);
    assert.ok(message.includes(errorName), `expected custom error ${errorName}, got: ${message.slice(0, 400)}`);
    return;
  }
  assert.fail(`expected revert with ${errorName}, but the call succeeded`);
}
