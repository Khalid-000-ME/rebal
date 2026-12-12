// Optional LLM layer (Claude). It only *explains* a decision the deterministic
// engine already made; it never sets amounts or destinations. Without
// ANTHROPIC_API_KEY (or an `ant auth login` profile, opted in via
// AGENT_LLM=claude) the agent runs fully deterministic, as `just test` does.
// Runtime prompts for the product's own agent live in ../../prompts/.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import Anthropic from "@anthropic-ai/sdk";

export const MODEL = process.env.AGENT_LLM_MODEL ?? "claude-opus-5-5";

export function llmEnabled(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY) || process.env.AGENT_LLM === "claude";
}

const SYSTEM = readFileSync(resolve(import.meta.dirname, "../../prompts/explain.md"), "utf-8");

export async function explain(facts: Record<string, unknown>): Promise<string | undefined> {
  if (!llmEnabled()) return undefined;
  try {
    const client = new Anthropic();
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      output_config: { effort: "low" },
      system: SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(facts) }],
    } as Anthropic.MessageCreateParamsNonStreaming);
    if (res.stop_reason === "refusal") return undefined;
    return res.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
  } catch (e) {
    console.warn("LLM explanation skipped:", e instanceof Anthropic.APIError ? `${e.status} ${e.message}` : String(e));
    return undefined;
  }
}
