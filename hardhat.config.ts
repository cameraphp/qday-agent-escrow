import type { HardhatUserConfig } from "hardhat/config";
import hardhatViem from "@nomicfoundation/hardhat-viem";
import hardhatNodeTestRunner from "@nomicfoundation/hardhat-node-test-runner";

// Hardhat is used only for local compilation, local tests and the local demo.
// Deployment to Aevum Testnet goes through scripts/deploy.ts, which performs an
// explicit chain-ID check (44005) before anything is signed. No private key or
// remote network is configured here on purpose.
const config: HardhatUserConfig = {
  plugins: [hardhatViem, hardhatNodeTestRunner],
  solidity: {
    profiles: {
      default: {
        version: "0.8.28",
        settings: {
          optimizer: { enabled: true, runs: 200 },
          // Conservative EVM target: avoids depending on newer opcodes that a
          // testnet may not support yet.
          evmVersion: "paris",
        },
      },
    },
  },
  networks: {
    hardhatLocal: { type: "edr-simulated", chainType: "l1" },
  },
};

export default config;
