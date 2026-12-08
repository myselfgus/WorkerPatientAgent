// Converte o SSE do modelo (formato OpenAI: choices[0].delta.content / reasoning_content)
// em eventos simples para a página: meta → thinking → delta… → done | error.

export type OutEvent =
  | { type: "meta"; [k: string]: unknown }
  | { type: "thinking" }
  | { type: "delta"; text: string }
  | { type: "done" }
  | { type: "error"; message: string };

const encoder = new TextEncoder();
const sse = (e: OutEvent) => encoder.encode(`data: ${JSON.stringify(e)}\n\n`);

export function eventsFromLine(line: string): OutEvent[] {
  if (!line.startsWith("data:")) return [];
  const data = line.slice(5).trim();
  if (!data || data === "[DONE]") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return [];
  }
  const o = parsed as { response?: unknown; choices?: { delta?: { content?: unknown; reasoning_content?: unknown } }[] };
  const delta = o.choices?.[0]?.delta;
  const out: OutEvent[] = [];
  if (typeof delta?.reasoning_content === "string" && delta.reasoning_content) out.push({ type: "thinking" });
  const text = typeof delta?.content === "string" ? delta.content : typeof o.response === "string" ? o.response : "";
  if (text) out.push({ type: "delta", text });
  return out;
}

// Anthropic Messages API streaming: event: content_block_delta + data: { delta: { text: ... } }
export function anthropicEvents(upstream: ReadableStream<Uint8Array>, meta: Record<string, unknown>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = "";

  return upstream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(controller) {
        controller.enqueue(sse({ type: "meta", ...meta }));
      },
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) {
            eventName = "";
            continue;
          }
          if (line.startsWith("event:")) {
            eventName = line.slice(6).trim();
            continue;
          }
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") continue;
          if (eventName !== "content_block_delta") continue;
          try {
            const parsed = JSON.parse(data) as { delta?: { text?: unknown } };
            const text = parsed.delta?.text;
            if (typeof text === "string" && text) {
              controller.enqueue(sse({ type: "delta", text }));
            }
          } catch {
            // ignora linhas inválidas
          }
        }
      },
      flush(controller) {
        controller.enqueue(sse({ type: "done" }));
      },
    }),
  );
}

export function modelEvents(upstream: ReadableStream<Uint8Array>, meta: Record<string, unknown>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  let buffer = "";
  let thinkingSent = false;

  const emit = (controller: TransformStreamDefaultController<Uint8Array>, line: string) => {
    for (const e of eventsFromLine(line)) {
      if (e.type === "thinking") {
        if (thinkingSent) continue;
        thinkingSent = true;
      }
      controller.enqueue(sse(e));
    }
  };

  return upstream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(controller) {
        controller.enqueue(sse({ type: "meta", ...meta }));
      },
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) emit(controller, line.trim());
      },
      flush(controller) {
        buffer += decoder.decode();
        if (buffer.trim()) emit(controller, buffer.trim());
        controller.enqueue(sse({ type: "done" }));
      },
    }),
  );
}
