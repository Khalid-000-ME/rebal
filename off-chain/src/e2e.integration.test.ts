// Devnet end-to-end: the 5-scene demo against a live Yaci devnet
// (deterministic agent, no LLM, no API keys). Skips without INDEXER_URL.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const devnet = Boolean(process.env.INDEXER_URL);

describe.skipIf(!devnet)("agent shield e2e (devnet)", () => {
  it(
    "drain rejected, 10x rejected, agent saves, keeper saves after grace, owner withdraws",
    async () => {
      const dir = mkdtempSync(join(tmpdir(), "agent-shield-e2e-"));
      process.env.SHIELD_STATE_DIR = dir;
      process.env.SHIELD_KEYS_DIR = join(dir, "keys");
      process.env.SHIELD_LOG_DIR = join(dir, "logs");
      delete process.env.ANTHROPIC_API_KEY;
    delete process.env.NVIDIA_API_KEY; // deterministic agent
      const { loadEnv } = await import("./node.js");
      const { demo } = await import("./cli.js");
      await expect(demo(loadEnv())).resolves.toBeUndefined();
    },
    15 * 60_000,
  );
});
