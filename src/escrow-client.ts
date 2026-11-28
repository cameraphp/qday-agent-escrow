/**
 * Typed viem client for AgentEscrow. Kept separate from the policy engine:
 * this module talks to the chain, `agent.ts` decides. Nothing here evaluates
 * evidence and nothing in `agent.ts` can sign.
 *
 * Writes are split by role. The agent's handle (`AgentActions`) exposes only
 * `requestRelease`; it has no method that can approve or refund. Every write
 * first checks the chain ID and simulates the call, so a wrong network or a
 * revert is caught before anything is signed.
 */
import {
  erc20Abi,
  parseEventLogs,
  type ContractFunctionArgs,
  type Account,
  type Address,
  type Chain,
  type Hash,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from "viem";
import { agentEscrowAbi } from "./abi.ts";
import type { EscrowSnapshot, EscrowStatus } from "./agent.ts";
import { assertChainId } from "./config.ts";

export const ESCROW_STATUSES: readonly EscrowStatus[] = ["None", "Funded", "ReleaseRequested", "Released", "Refunded"];

export interface OnchainEscrow extends EscrowSnapshot {
  id: bigint;
  buyer: Address;
  agent: Address;
  evidenceHash: Hex;
}

export interface TxResult {
  hash: Hash;
  receipt: TransactionReceipt;
}

/**
 * A transaction that was broadcast but did not succeed on inclusion. It carries
 * the hash, because that is exactly the value an audit trail must not lose: the
 * transaction exists on-chain even though it reverted.
 */
export class TransactionRevertedError extends Error {
  readonly hash: Hash;
  constructor(hash: Hash, status: string) {
    super(`Transaction ${hash} did not succeed (receipt status: ${status})`);
    this.name = "TransactionRevertedError";
    this.hash = hash;
  }
}

export type AnyPublicClient = PublicClient<Transport, Chain | undefined>;
export type SignerClient = WalletClient<Transport, Chain | undefined, Account>;

export interface EscrowTarget {
  publicClient: AnyPublicClient;
  escrowAddress: Address;
  /** Chain ID every write must observe before signing (44005 on Aevum). */
  expectedChainId: number;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export function createEscrowReader({ publicClient, escrowAddress }: Pick<EscrowTarget, "publicClient" | "escrowAddress">) {
  const read = { address: escrowAddress, abi: agentEscrowAbi } as const;
  return {
    escrowAddress,
    async getEscrow(id: bigint): Promise<OnchainEscrow> {
      const e = await publicClient.readContract({ ...read, functionName: "getEscrow", args: [id] });
      return {
        id,
        buyer: e.buyer,
        seller: e.seller,
        agent: e.agent,
        amount: e.amount,
        deadline: e.deadline,
        status: statusName(e.status),
        taskHash: e.taskHash,
        evidenceHash: e.evidenceHash,
      };
    },
    escrowCount: () => publicClient.readContract({ ...read, functionName: "escrowCount" }),
    token: () => publicClient.readContract({ ...read, functionName: "token" }),
    taskHashUsed: (taskHash: Hex) => publicClient.readContract({ ...read, functionName: "taskHashUsed", args: [taskHash] }),
    async tokenBalance(owner: Address): Promise<bigint> {
      const token = await publicClient.readContract({ ...read, functionName: "token" });
      return publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
    },
  };
}
export type EscrowReader = ReturnType<typeof createEscrowReader>;

export function statusName(raw: number): EscrowStatus {
  const name = ESCROW_STATUSES[raw];
  if (!name) throw new Error(`Unknown escrow status ${raw}`);
  return name;
}

// ---------------------------------------------------------------------------
// Writes, split by role
// ---------------------------------------------------------------------------

export interface CreateEscrowParams {
  seller: Address;
  agent: Address;
  amount: bigint;
  deadline: bigint;
  taskHash: Hex;
}

/** The ONLY write capability handed to the agent. */
export interface AgentActions {
  readonly account: Address;
  requestRelease(id: bigint, evidenceHash: Hex): Promise<TxResult>;
}

export interface BuyerActions {
  readonly account: Address;
  approveToken(amount: bigint): Promise<TxResult>;
  createEscrow(params: CreateEscrowParams): Promise<TxResult & { escrowId: bigint }>;
  /** Explicit human step: the buyer restates the evidence hash they reviewed. */
  approveRelease(id: bigint, expectedEvidenceHash: Hex): Promise<TxResult>;
  /** Refuses the agent's request and returns the escrow to Funded. No tokens move. */
  rejectRelease(id: bigint): Promise<TxResult>;
  refund(id: bigint): Promise<TxResult>;
}

export function createAgentActions(target: EscrowTarget, wallet: SignerClient): AgentActions {
  const send = makeSender(target, wallet);
  return {
    account: wallet.account.address,
    requestRelease: (id, evidenceHash) => send("requestRelease", [id, evidenceHash]),
  };
}

export function createBuyerActions(target: EscrowTarget, wallet: SignerClient): BuyerActions {
  const send = makeSender(target, wallet);
  const { publicClient, escrowAddress, expectedChainId } = target;
  return {
    account: wallet.account.address,
    async approveToken(amount) {
      await assertChainId(publicClient, expectedChainId);
      const token = await publicClient.readContract({ address: escrowAddress, abi: agentEscrowAbi, functionName: "token" });
      const { request } = await publicClient.simulateContract({
        account: wallet.account,
        address: token,
        abi: erc20Abi,
        functionName: "approve",
        args: [escrowAddress, amount],
      });
      return confirm(publicClient, await wallet.writeContract({ ...request, chain: wallet.chain }));
    },
    async createEscrow(p) {
      if (p.amount > (1n << 96n) - 1n) throw new RangeError("amount exceeds uint96");
      const result = await send("createEscrow", [p.seller, p.agent, p.amount, p.deadline, p.taskHash]);
      // Read the id from our own receipt's event, not from escrowCount, which
      // could already include someone else's escrow created in the same block.
      const [created] = parseEventLogs({
        abi: agentEscrowAbi,
        eventName: "EscrowCreated",
        logs: result.receipt.logs.filter((l) => l.address.toLowerCase() === escrowAddress.toLowerCase()),
      });
      if (!created) throw new Error("EscrowCreated event not found in receipt");
      return { ...result, escrowId: created.args.id };
    },
    approveRelease: (id, expectedEvidenceHash) => send("approveRelease", [id, expectedEvidenceHash]),
    rejectRelease: (id) => send("rejectRelease", [id]),
    refund: (id) => send("refund", [id]),
  };
}

type WriteName = "createEscrow" | "requestRelease" | "approveRelease" | "rejectRelease" | "refund";
type WriteArgs<F extends WriteName> = ContractFunctionArgs<typeof agentEscrowAbi, "nonpayable", F>;

function makeSender(target: EscrowTarget, wallet: SignerClient) {
  const { publicClient, escrowAddress, expectedChainId } = target;
  return async function send<F extends WriteName>(functionName: F, args: WriteArgs<F>): Promise<TxResult> {
    // 1. Never sign on the wrong chain.
    await assertChainId(publicClient, expectedChainId);
    // 2. Simulate: surfaces custom-error reverts (NotAgent, InvalidStatus, ...) before signing.
    const { request } = await publicClient.simulateContract({
      account: wallet.account,
      address: escrowAddress,
      abi: agentEscrowAbi,
      functionName,
      args,
      // Cast: viem cannot narrow a union of function names generically; the
      // caller-facing `WriteArgs<F>` above keeps argument types checked.
    } as unknown as Parameters<AnyPublicClient["simulateContract"]>[0]);
    // 3. Sign and wait for inclusion.
    const hash = await wallet.writeContract({ ...(request as Parameters<SignerClient["writeContract"]>[0]), chain: wallet.chain });
    return confirm(publicClient, hash);
  };
}

async function confirm(publicClient: AnyPublicClient, hash: Hash): Promise<TxResult> {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new TransactionRevertedError(hash, receipt.status);
  return { hash, receipt };
}
