import { keccak256, stringToBytes, type Hex } from "viem";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Deterministic JSON encoding: object keys sorted, no whitespace. The same
 * logical object always yields the same bytes, so its keccak256 hash can be
 * recomputed independently by the buyer, the agent and a reviewer.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(normalize(value, 0));
}

export function hashCanonical(value: unknown): Hex {
  return keccak256(stringToBytes(canonicalJson(value)));
}

const MAX_DEPTH = 16;

function normalize(value: unknown, depth: number): Json {
  if (depth > MAX_DEPTH) throw new TypeError("canonicalJson: nesting too deep");
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonicalJson: non-finite number");
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => normalize(item, depth + 1));
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: { [key: string]: Json } = {};
    for (const key of Object.keys(value).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item === undefined) throw new TypeError(`canonicalJson: undefined at "${key}"`);
      out[key] = normalize(item, depth + 1);
    }
    return out;
  }
  // bigint, undefined, functions, symbols, class instances: refuse rather than guess.
  throw new TypeError(`canonicalJson: unsupported value of type ${typeof value}`);
}
