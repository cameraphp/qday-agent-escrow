import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { agentEscrowAbi, mockErc20Abi } from "../src/abi.ts";

describe("generated ABI", () => {
  it("matches the compiled artifacts (run `npm run abi:export` if this fails)", () => {
    const escrow = JSON.parse(readFileSync("artifacts/contracts/AgentEscrow.sol/AgentEscrow.json", "utf8")).abi;
    const mock = JSON.parse(readFileSync("artifacts/contracts/mocks/MockERC20.sol/MockERC20.json", "utf8")).abi;
    assert.deepEqual(agentEscrowAbi, escrow);
    assert.deepEqual(mockErc20Abi, mock);
  });
});
