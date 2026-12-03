import type { LanguageModel } from "./sample";

const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

function requireEnv(name: "OPENAI_API_KEY" | "ANTHROPIC_API_KEY"): string {
  const value = process.env[name];
  if (!value) throw new Error("The live model is not configured.");
  return value;
}

async function readText(response: Response): Promise<string> {
  if (!response.ok) {
    throw new Error(`The model request failed (${response.status}).`);
  }
  return response.text();
}

export function createOpenAIModel(): LanguageModel {
  return {
    id: "openai",
    label: "OpenAI",
    mode: "live",
    async complete(system, user) {
      const response = await fetch(OPENAI_URL, {
        method: "POST",
        signal: AbortSignal.timeout(25_000),
        headers: {
          Authorization: `Bearer ${requireEnv("OPENAI_API_KEY")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || "gpt-4o-mini",
          temperature: 0.3,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
        }),
      });
      const raw = await readText(response);
      const data = JSON.parse(raw) as {
        choices?: { message?: { content?: string | null } }[];
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content?.trim()) throw new Error("The model returned an empty response.");
      return content;
    },
  };
}

export function createAnthropicModel(): LanguageModel {
  return {
    id: "anthropic",
    label: "Anthropic",
    mode: "live",
    async complete(system, user) {
      const response = await fetch(ANTHROPIC_URL, {
        method: "POST",
        signal: AbortSignal.timeout(25_000),
        headers: {
          "x-api-key": requireEnv("ANTHROPIC_API_KEY"),
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest",
          max_tokens: 1400,
          temperature: 0.3,
          system,
          messages: [{ role: "user", content: user }],
        }),
      });
      const raw = await readText(response);
      const data = JSON.parse(raw) as {
        content?: { type: string; text?: string }[];
      };
      const content = (data.content ?? [])
        .filter((block) => block.type === "text" && block.text)
        .map((block) => block.text)
        .join("\n")
        .trim();
      if (!content) throw new Error("The model returned an empty response.");
      return content;
    },
  };
}
