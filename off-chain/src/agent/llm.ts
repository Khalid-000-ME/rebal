// Optional LLM layer (Claude, or NVIDIA's hosted models). It only *explains* a
// decision the deterministic engine already made; it never sets amounts or
// destinations. Without ANTHROPIC_API_KEY / NVIDIA_API_KEY (or an `ant auth
// login` profile, opted in via AGENT_LLM=claude) the agent runs fully
// deterministic, as `just test` does. Claude wins when both keys are set.
// Runtime prompts for the product's own agent live in ../../prompts/.
import { readFileSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

const useClaude = () => Boolean(process.env.ANTHROPIC_API_KEY) || process.env.AGENT_LLM === "claude";
const useNvidia = () => !useClaude() && Boolean(process.env.NVIDIA_API_KEY);

export const MODEL =
  process.env.AGENT_LLM_MODEL ?? (useNvidia() ? "nvidia/nemotron-3.5-lightning-30b-a3b" : "claude-opus-5-5");

export function llmEnabled(): boolean {
  return useClaude() || useNvidia();
}

/** NVIDIA's API is OpenAI-compatible chat completions. */
async function explainNvidia(facts: Record<string, unknown>): Promise<string | undefined> {
  const r = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 512,
      temperature: 0.2,
      // Nemotron is a reasoning model; a two-sentence explanation needs no thinking budget.
      chat_template_kwargs: { enable_thinking: false },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: JSON.stringify(facts) },
      ],
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!r.ok) throw new Error(`NVIDIA ${r.status} ${(await r.text()).slice(0, 200)}`);
  const body = (await r.json()) as { choices?: { message?: { content?: string } }[] };
  return body.choices?.[0]?.message?.content?.trim() || undefined;
}

const SYSTEM = (() => {
  try {
    return readFileSync(new URL("../../prompts/explain.md", import.meta.url), "utf-8");
  } catch {
    return "Explain this vault action to its owner in at most two plain sentences, using only the facts given.";
  }
})();

export async function explain(facts: Record<string, unknown>): Promise<string | undefined> {
  if (!llmEnabled()) return undefined;
  if (useNvidia()) {
    try {
      return await explainNvidia(facts);
    } catch (e) {
      console.warn("LLM explanation skipped:", String(e));
      return undefined;
    }
  }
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
