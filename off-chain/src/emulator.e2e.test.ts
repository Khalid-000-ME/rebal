// End-to-end on the in-memory emulator: the real transactions, the real
// validators (Scalus evaluator). Needs no devnet, no keys, no network.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it(
  "5 scenes: drain / over-reaction / fake-owner rejected; agent saves; keeper saves after grace; owner withdraws",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "agent-shield-emu-"));
    process.env.SHIELD_EMULATOR = "1";
    process.env.SHIELD_STATE_DIR = dir;
    process.env.SHIELD_KEYS_DIR = join(dir, "keys");
    process.env.SHIELD_LOG_DIR = join(dir, "logs");
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.NVIDIA_API_KEY;
    const { loadEnv } = await import("./node.js");
    const { demo } = await import("./cli.js");
    await expect(demo(loadEnv())).resolves.toBeUndefined();
    const { readLog } = await import("./agent/log.js");
    const log = readLog();
    expect(log.filter((d) => d.actor === "attack" && d.outcome === "rejected")).toHaveLength(3);
    expect(log.filter((d) => d.actor !== "attack" && d.outcome === "submitted").map((d) => d.actor)).toEqual(["agent", "keeper"]);
  },
  5 * 60_000,
);
