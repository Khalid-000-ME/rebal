// Decision log: every action is a JSON record; its sha256 goes on-chain in the
// Save redeemer (decision_hash) and in CIP-20 metadata (label 674).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export const LOG_DIR =
  process.env.SHIELD_LOG_DIR ?? (process.env.VERCEL ? "/tmp/rebal-logs" : resolve(import.meta.dirname, "../../logs"));

export type Decision = {
  at: string;
  actor: "agent" | "keeper" | "attack";
  model: string;
  action: string;
  amountLovelace?: string;
  healthBefore?: string;
  healthAfter?: string;
  need?: string;
  reason: string;
  llmExplanation?: string;
  txHash?: string;
  outcome?: "submitted" | "rejected" | "skipped";
  error?: string;
};

const stable = (d: Decision) => JSON.stringify(d, Object.keys(d).sort());

export function decisionHash(d: Decision): string {
  return createHash("sha256").update(stable(d)).digest("hex");
}

export function record(d: Decision, hash = decisionHash(d)): string {
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    writeFileSync(resolve(LOG_DIR, `${Date.now()}-${hash.slice(0, 16)}.json`), JSON.stringify({ hash, ...d }, null, 2));
  } catch {
    /* read-only filesystem: the hash still goes on-chain */
  }
  return hash;
}

export function readLog(): (Decision & { hash: string })[] {
  try {
    return readdirSync(LOG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort()
      .map((f) => JSON.parse(readFileSync(resolve(LOG_DIR, f), "utf-8")));
  } catch {
    return [];
  }
}
