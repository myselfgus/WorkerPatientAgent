export type Role = "user" | "assistant";
export interface ChatMessage {
  role: Role;
  content: string;
}

const MAX_TURNS = 100;
const MAX_CHARS = 200_000;

export function parseMessages(input: unknown): ChatMessage[] | null {
  if (!input || typeof input !== "object" || !Array.isArray((input as { messages?: unknown }).messages)) return null;
  const raw = (input as { messages: unknown[] }).messages.slice(-MAX_TURNS);
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    if (!m || typeof m !== "object") return null;
    const { role, content } = m as { role?: unknown; content?: unknown };
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return null;
    const text = content.trim();
    if (!text || text.length > MAX_CHARS) return null;
    messages.push({ role, content: text });
  }
  if (messages.length === 0 || messages[messages.length - 1].role !== "user") return null;
  return messages;
}
