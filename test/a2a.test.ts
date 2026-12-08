import { beforeEach, describe, expect, it, vi } from "vitest";

// PatientAgent falso: o handler só chama a2aEnviar/a2aTask no stub do paciente.
const agente = vi.hoisted(() => ({
  a2aEnviar: vi.fn(),
  a2aTask: vi.fn(),
  getAgentByName: vi.fn(),
  routeAgentRequest: vi.fn(async () => new Response("agents sdk")),
}));
vi.mock("agents", () => ({ getAgentByName: agente.getAgentByName, routeAgentRequest: agente.routeAgentRequest }));
vi.mock("cloudflare:workers", () => ({ WorkerEntrypoint: class {} }));
vi.mock("../src/patient-agent", () => ({ PatientAgent: class {} }));

import {
  A2A_DEFAULT_MODEL,
  type A2ATask,
  type PedidoA2A,
  agentCard,
  buildTask,
  canonicalMethod,
  chooseModel,
  extractText,
  ferramentasA2A,
  handleA2A,
  matchA2A,
  parseRpcEnvelope,
  parseSendParams,
} from "../src/a2a";
import { agendaTools } from "../src/agenda";
import worker from "../src/server";

const SLUG = "ana-silva";
const BASE = `https://ask.test/agents/patient-agent/${SLUG}/a2a`;

function fakeBucket(keys: string[]) {
  return {
    async list(opts: { prefix?: string; limit?: number }) {
      const objects = keys.filter((k) => k.startsWith(opts.prefix ?? "")).slice(0, opts.limit ?? 1000).map((key) => ({ key, size: 1 }));
      return { objects, truncated: false, delimitedPrefixes: [] };
    },
  };
}

const env = { BUCKET: fakeBucket([`patients/${SLUG}/MEMORY.md`]), PatientAgent: {} } as unknown as Env;

const rpc = (body: unknown, url = BASE) =>
  handleA2A(
    new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }),
    env,
    new URL(url).pathname,
  );

const send = (params: unknown, method = "message/send") => rpc({ jsonrpc: "2.0", id: 1, method, params });
const userMsg = (text: string, extra: Record<string, unknown> = {}) => ({ role: "user", messageId: "m1", parts: [{ kind: "text", text }], ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  agente.getAgentByName.mockResolvedValue({ a2aEnviar: agente.a2aEnviar, a2aTask: agente.a2aTask });
  agente.a2aEnviar.mockImplementation(async (p: PedidoA2A) => buildTask(p, SLUG, { state: "completed", text: "resposta do agente" }));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("rota A2A", () => {
  it("reconhece endpoint e cartão; ignora o resto", () => {
    expect(matchA2A(`/agents/patient-agent/${SLUG}/a2a`)).toEqual({ slug: SLUG, card: false });
    expect(matchA2A(`/agents/patient-agent/${SLUG}/a2a/.well-known/agent-card.json`)).toEqual({ slug: SLUG, card: true });
    expect(matchA2A(`/agents/patient-agent/${SLUG}`)).toBeNull();
    expect(matchA2A(`/agents/patient-agent/${SLUG}/a2a/outra`)).toBeNull();
    expect(matchA2A("/api/patients")).toBeNull();
  });

  it("404 para pasta inexistente e slug inválido, sem acordar o agente", async () => {
    const url = "https://ask.test/agents/patient-agent/nao-existe/a2a";
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tasks/get", params: { id: "x" } }, url))?.status).toBe(404);
    const card = "https://ask.test/agents/patient-agent/ana-silva%2F..%2Fbruno/a2a/.well-known/agent-card.json";
    expect((await handleA2A(new Request(card), env, new URL(card).pathname))?.status).toBe(404);
    expect(agente.getAgentByName).not.toHaveBeenCalled();
  });

  it("o worker atende a A2A antes do routeAgentRequest", async () => {
    const res = await worker.fetch(new Request(`${BASE}/.well-known/agent-card.json`) as never, env);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { name: string }).name).toBe(`WSK PatientAgent (${SLUG})`);
    expect(agente.routeAgentRequest).not.toHaveBeenCalled();
    await worker.fetch(new Request(`https://ask.test/agents/patient-agent/${SLUG}`) as never, env);
    expect(agente.routeAgentRequest).toHaveBeenCalledOnce();
  });

  it("405 para método HTTP errado", async () => {
    expect((await handleA2A(new Request(BASE), env, new URL(BASE).pathname))?.status).toBe(405);
  });
});

describe("cartão do agente", () => {
  it("tem url absoluta, JSONRPC, sem streaming nem push, skill conversar e segurança ainda vazia", async () => {
    const res = await handleA2A(new Request(`${BASE}/.well-known/agent-card.json`), env, new URL(`${BASE}/.well-known/agent-card.json`).pathname);
    const card = (await res!.json()) as ReturnType<typeof agentCard>;
    expect(card).toMatchObject({
      protocolVersion: "0.3.0",
      name: "WSK PatientAgent (ana-silva)",
      url: BASE,
      preferredTransport: "JSONRPC",
      capabilities: { streaming: false, pushNotifications: false },
      defaultInputModes: ["text/plain"],
      defaultOutputModes: ["text/plain"],
      securitySchemes: {},
      security: [],
    });
    expect(card.skills.map((s) => s.id)).toEqual(["conversar"]);
    expect(card.description).toMatch(/paciente/);
  });
});

describe("JSON-RPC", () => {
  it("JSON inválido → -32700", async () => {
    expect(await (await rpc("{nao json"))!.json()).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido." } });
  });

  it("envelope inválido → -32600", () => {
    expect(parseRpcEnvelope({ id: 1, method: "x" })).toBeInstanceOf(Error);
    expect(parseRpcEnvelope([{ jsonrpc: "2.0", method: "x" }])).toBeInstanceOf(Error);
    expect(parseRpcEnvelope({ jsonrpc: "2.0", id: 7, method: "tasks/get", params: { id: "t" } })).toEqual({ id: 7, method: "tasks/get", params: { id: "t" } });
  });

  it("método desconhecido → -32601", async () => {
    const body = (await (await rpc({ jsonrpc: "2.0", id: "a", method: "tasks/cancel", params: {} }))!.json()) as { id: string; error: { code: number } };
    expect(body.id).toBe("a");
    expect(body.error.code).toBe(-32601);
  });

  it("aliases da v1.0", () => {
    expect(canonicalMethod("SendMessage")).toBe("message/send");
    expect(canonicalMethod("GetTask")).toBe("tasks/get");
    expect(canonicalMethod("message/stream")).toBeNull();
  });

  it("params inválidos → -32602", async () => {
    for (const params of [undefined, {}, { message: { parts: [] } }, { message: userMsg("oi", { contextId: "../x" }) }, { message: userMsg("oi"), metadata: { model: "gpt" } }]) {
      const body = (await (await send(params))!.json()) as { error: { code: number } };
      expect(body.error.code).toBe(-32602);
    }
    const get = (await (await rpc({ jsonrpc: "2.0", id: 1, method: "tasks/get", params: {} }))!.json()) as { error: { code: number } };
    expect(get.error.code).toBe(-32602);
    expect(agente.a2aEnviar).not.toHaveBeenCalled();
  });
});

describe("extração de texto e modelo", () => {
  it("junta as parts de texto (kind, type ou só text) e ignora o resto", () => {
    expect(extractText([{ kind: "text", text: " a " }, { kind: "file", file: {} }, { type: "text", text: "b" }, { text: "c" }, { kind: "data", text: "x" }])).toBe("a\n\nb\n\nc");
    expect(extractText(null)).toBe("");
  });

  it("modelo por params.metadata ou message.metadata; padrão Claude Haiku 5.5", () => {
    expect(A2A_DEFAULT_MODEL).toBe("claude-haiku-5.5");
    expect(chooseModel({ message: userMsg("oi") })).toBe("claude-haiku-5.5");
    expect(chooseModel({ message: userMsg("oi"), metadata: { model: "claude-opus-5.5" } })).toBe("claude-opus-5.5");
    expect(chooseModel({ message: userMsg("oi", { metadata: { model: "glm-5.3" } }) })).toBe("glm-5.3");
    expect(chooseModel({ message: userMsg("oi"), metadata: { model: "toString" } })).toBeNull();
  });

  it("contextId: continua o que veio, senão cria um novo", () => {
    const a = parseSendParams({ message: userMsg("oi", { contextId: "ctx-1" }) }) as PedidoA2A;
    expect(a.contextId).toBe("ctx-1");
    const b = parseSendParams({ message: userMsg("oi") }) as PedidoA2A;
    expect(b.contextId).toMatch(/^[0-9a-f-]{36}$/);
    expect(b.taskId).not.toBe(a.taskId);
  });
});

describe("message/send e tasks/get", () => {
  it("devolve a Task completa e repassa texto, modelo e contexto ao PatientAgent do paciente", async () => {
    const res = await send({ message: userMsg("Resuma a última consulta", { contextId: "ctx-9" }), metadata: { model: "claude-sonnet-5.5" } }, "SendMessage");
    const { result } = (await res!.json()) as { result: A2ATask };
    expect(agente.getAgentByName).toHaveBeenCalledWith(env.PatientAgent, SLUG);
    expect(agente.a2aEnviar).toHaveBeenCalledWith(expect.objectContaining({ text: "Resuma a última consulta", model: "claude-sonnet-5.5", contextId: "ctx-9" }));
    expect(result).toMatchObject({
      kind: "task",
      contextId: "ctx-9",
      status: { state: "completed", message: { role: "agent", parts: [{ kind: "text", text: "resposta do agente" }] } },
      artifacts: [{ name: "resposta", parts: [{ kind: "text", text: "resposta do agente" }] }],
      metadata: { patientSlug: SLUG, model: "claude-sonnet-5.5" },
    });
    expect(result.history.map((m) => m.role)).toEqual(["user", "agent"]);
  });

  it("erro do modelo → state failed com a mensagem, sem artefato", () => {
    const pedido = parseSendParams({ message: userMsg("oi") }) as PedidoA2A;
    const task = buildTask(pedido, SLUG, { state: "failed", text: "limite de taxa" });
    expect(task.status.state).toBe("failed");
    expect(task.status.message.parts[0]!.text).toBe("limite de taxa");
    expect(task.artifacts).toEqual([]);
  });

  it("falha inesperada do DO → -32603 sem stack", async () => {
    agente.a2aEnviar.mockRejectedValueOnce(new Error("caiu\n    at foo (x.ts:1)"));
    const body = (await (await send({ message: userMsg("oi") }))!.json()) as { error: { code: number; message: string } };
    expect(body.error).toEqual({ code: -32603, message: "caiu" });
  });

  it("tasks/get devolve a Task guardada ou -32001", async () => {
    const task = buildTask(parseSendParams({ message: userMsg("oi") }) as PedidoA2A, SLUG, { state: "completed", text: "ok" });
    agente.a2aTask.mockResolvedValueOnce(task);
    const ok = (await (await rpc({ jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: task.id, historyLength: 1 } }))!.json()) as { result: A2ATask };
    expect(agente.a2aTask).toHaveBeenCalledWith(task.id);
    expect(ok.result.id).toBe(task.id);
    expect(ok.result.history).toHaveLength(1);
    agente.a2aTask.mockResolvedValueOnce(null);
    const nf = (await (await rpc({ jsonrpc: "2.0", id: 3, method: "GetTask", params: { name: "tasks/nada" } }))!.json()) as { error: { code: number } };
    expect(agente.a2aTask).toHaveBeenLastCalledWith("nada");
    expect(nf.error.code).toBe(-32001);
  });

  it("log estruturado sem conteúdo clínico", async () => {
    await send({ message: userMsg("paciente com ideação suicida", { contextId: "c1" }) });
    const [tag, json] = vi.mocked(console.log).mock.calls.at(-1) as [string, string];
    expect(tag).toBe("a2a");
    const entry = JSON.parse(json);
    expect(entry).toMatchObject({ slug: SLUG, metodo: "message/send", modelo: "claude-haiku-5.5", estado: "completed" });
    expect(typeof entry.ms).toBe("number");
    expect(json).not.toMatch(/idea|suicid|resposta/);
  });
});

describe("ferramentas com aprovação humana", () => {
  it("ficam fora dos turnos A2A; leitura continua", () => {
    const tools = { ...agendaTools({} as Env, SLUG), outra_com_aprovacao: { needsApproval: async () => true }, ler_sessao: {} } as never;
    const ativas = ferramentasA2A(tools, ["agenda", "pagamento_conferir", "agenda_alterar", "pagamento_alterar", "outra_com_aprovacao", "ler_sessao"]);
    expect(ativas).toEqual(["agenda", "pagamento_conferir", "ler_sessao"]);
  });

  it("nomes fixos ficam bloqueados mesmo sem needsApproval", () => {
    expect(ferramentasA2A({ agenda_alterar: {}, pagamento_alterar: {} } as never, ["agenda_alterar", "pagamento_alterar"])).toEqual([]);
  });
});
