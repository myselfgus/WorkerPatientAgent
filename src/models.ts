// contextChars: orçamento de contexto por modelo (≈3,5 caracteres por token, com folga para a resposta).
export const MODELS = {
  "glm-5.3": { id: "@cf/zai-org/glm-5.3", label: "GLM 5.3", contextChars: 1_200_000 },
  "deepseek-v4.1-flash": { id: "@cf/deepseek-ai/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash", contextChars: 1_200_000 },
  "inkling-2-small": { id: "@cf/thinkingmachines/inkling-2-small", label: "Inkling 2 Small", contextChars: 1_200_000 },
  "claude-sonnet-5.5": { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5", contextChars: 1_000_000 },
  "claude-opus-5.5": { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5", contextChars: 1_000_000 },
  "claude-haiku-5.5": { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5", contextChars: 1_000_000 },
  "xai/grok-4.7": { id: "xai/grok-4.7", label: "Grok 4.7", contextChars: 1_000_000 },
  "gemini-4-hydrogen": { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", contextChars: 1_000_000 },
  "gemini-4-argon": { id: "gemini-4-argon", label: "Gemini 4 Argon", contextChars: 1_000_000 },
  "gemini-4-carbon": { id: "gemini-4-carbon", label: "Gemini 4 Carbon", contextChars: 1_000_000 },
  "gemini-4-neon": { id: "gemini-4-neon", label: "Gemini 4 Neon", contextChars: 1_000_000 },
} as const;
export type ModelKey = keyof typeof MODELS;
export const DEFAULT_MODEL: ModelKey = "glm-5.3";

/** Modelos que vão direto ao Gemini no Vertex AI (src/vertex.ts), sem AI Gateway e sem AI Studio. */
export const GEMINI_MODELS = ["gemini-4-hydrogen", "gemini-4-argon", "gemini-4-carbon", "gemini-4-neon"] as const;
export type GeminiModel = (typeof GEMINI_MODELS)[number];

export function isGemini(key: ModelKey): key is GeminiModel {
  return (GEMINI_MODELS as readonly string[]).includes(key);
}

export function parseModel(input: unknown): ModelKey | null {
  if (input === undefined) return DEFAULT_MODEL;
  return typeof input === "string" && Object.hasOwn(MODELS, input) ? (input as ModelKey) : null;
}
