/** Parte de uma mensagem do agente, no formato que o cliente lê (subconjunto de UIMessage["parts"]). */
export type Part = { type: string; text?: string; state?: string; input?: Record<string, unknown>; toolName?: string; errorText?: string; approval?: { id: string; approved?: boolean } };
