/**
 * A2A (Agent2Agent, JSON-RPC 2.0 sobre HTTP) para o PatientAgent de cada paciente.
 *
 *   GET  /agents/patient-agent/<slug>/a2a/.well-known/agent-card.json  → cartão do agente
 *   POST /agents/patient-agent/<slug>/a2a                              → message/send (SendMessage), tasks/get (GetTask)
 *
 * Quem responde é o MESMO PatientAgent (mesmas ferramentas e memória do paciente). Cada contextId é uma conversa
 * separada da página do médico: o PatientAgent do paciente abre um agente filho (facet, mesma classe) por contextId,
 * com transcrição própria — ver PatientAgent.a2aEnviar. Sem streaming e sem push: cada message/send roda um turno
 * completo e devolve a Task já terminada.
 */
import { getAgentByName } from "agents";
import type { ToolSet } from "ai";

import { isPatientId } from "./context";
import { type ModelKey, parseModel } from "./models";
import { PatientFiles } from "./patient-files";

import type { PatientAgent } from "./patient-agent";

export const A2A_PROTOCOL_VERSION = "0.3.0";
export const A2A_DEFAULT_MODEL: ModelKey = "claude-haiku-5.5";
const MAX_BODY = 1024 * 1024;
const MAX_TEXT = 200_000;
const CONTEXT_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ROUTE = /^\/agents\/patient-agent\/([^/]+)\/a2a(\/\.well-known\/agent-card\.json)?\/?$/;

/** Ferramentas que pedem a confirmação do Dr. Gustavo na conversa. Nunca rodam pela A2A. */
export const FERRAMENTAS_COM_APROVACAO = ["agenda_alterar", "pagamento_alterar"] as const;

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  TASK_NOT_FOUND: -32001,
} as const;

export interface A2APart {
  kind: "text";
  text: string;
}

export interface A2AMessage {
  kind: "message";
  role: "user" | "agent";
  messageId: string;
  parts: A2APart[];
  contextId?: string;
  taskId?: string;
}

export interface A2ATask {
  kind: "task";
  id: string;
  contextId: string;
  status: { state: "completed" | "failed"; timestamp: string; message: A2AMessage };
  history: A2AMessage[];
  artifacts: { artifactId: string; name: "resposta"; parts: A2APart[] }[];
  metadata: { patientSlug: string; model: ModelKey };
}

/** Pedido que o worker repassa ao PatientAgent do paciente. */
export interface PedidoA2A {
  taskId: string;
  contextId: string;
  text: string;
  model: ModelKey;
  userMessageId: string;
}

/** Resultado de um turno do agente filho da conversa A2A. */
export interface TurnoA2A {
  state: "completed" | "failed";
  text: string;
}

type JsonRpcId = string | number | null;

class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- rota ----------

export function matchA2A(pathname: string): { slug: string; card: boolean } | null {
  const m = ROUTE.exec(pathname);
  if (!m) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(m[1]);
  } catch {
    slug = "";
  }
  return { slug, card: !!m[2] };
}

export function endpointUrl(origin: string, slug: string): string {
  return `${origin}/agents/patient-agent/${encodeURIComponent(slug)}/a2a`;
}

export function agentCard(origin: string, slug: string) {
  const url = endpointUrl(origin, slug);
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: `WSK PatientAgent (${slug})`,
    description:
      "Agente clínico dedicado a um único paciente do Dr. Gustavo (psiquiatra): lê sessões, transcrições, documentos e memória do paciente e responde em português do Brasil, citando a origem. Ações que alteram agenda ou pagamento exigem a página do médico e não rodam por aqui.",
    url,
    preferredTransport: "JSONRPC",
    additionalInterfaces: [{ url, transport: "JSONRPC" }],
    version: "1.0.0",
    provider: { organization: "WSK", url: origin },
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    securitySchemes: {},
    security: [],
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "conversar",
        name: "Conversar com o agente clínico do paciente",
        description:
          "Perguntas sobre este paciente: consultas e sua evolução, transcrições, documentação, medicações e doses (conferidas na base oficial), hipóteses, planos, agenda e pagamentos (só leitura). Cada contextId é uma conversa própria, separada da conversa da página do médico.",
        tags: ["clinico", "psiquiatria", "paciente"],
        examples: ["Resuma a evolução do paciente nas últimas três consultas.", "Quais medicações e doses estão em uso?"],
        inputModes: ["text/plain"],
        outputModes: ["text/plain"],
      },
    ],
  };
}

// ---------- JSON-RPC ----------

const rpcResult = (id: JsonRpcId, result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
const rpcError = (id: JsonRpcId, code: number, message: string) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Nome canônico do método (aliases da v1.0 → v0.3). null se não for suportado. */
export function canonicalMethod(method: string): "message/send" | "tasks/get" | null {
  if (method === "message/send" || method === "SendMessage") return "message/send";
  if (method === "tasks/get" || method === "GetTask") return "tasks/get";
  return null;
}

export function parseRpcEnvelope(body: unknown): { id: JsonRpcId; method: string; params: unknown } | RpcError {
  if (!isRecord(body) || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return new RpcError(JSONRPC.INVALID_REQUEST, "Pedido JSON-RPC 2.0 inválido.");
  }
  const id = body.id ?? null;
  if (id !== null && typeof id !== "string" && typeof id !== "number") return new RpcError(JSONRPC.INVALID_REQUEST, "id inválido.");
  return { id, method: body.method, params: body.params };
}

/** Texto das parts de texto (v0.3: kind "text"; v1.0: type "text" ou part só com text). */
export function extractText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .filter(isRecord)
    .filter((p) => (p.kind === "text" || p.type === "text" || (p.kind === undefined && p.type === undefined)) && typeof p.text === "string")
    .map((p) => (p.text as string).trim())
    .filter(Boolean)
    .join("\n\n");
}

/** Modelo do pedido: params.metadata.model ou params.message.metadata.model; padrão da A2A = Claude Haiku 5.5. */
export function chooseModel(params: Record<string, unknown>): ModelKey | null {
  const message = isRecord(params.message) ? params.message : {};
  const fromParams = isRecord(params.metadata) ? params.metadata.model : undefined;
  const fromMessage = isRecord(message.metadata) ? message.metadata.model : undefined;
  const requested = fromParams ?? fromMessage;
  if (requested === undefined) return A2A_DEFAULT_MODEL;
  return parseModel(requested);
}

/** Valida params de message/send e monta o pedido para o PatientAgent. */
export function parseSendParams(params: unknown): PedidoA2A | RpcError {
  if (!isRecord(params) || !isRecord(params.message)) return new RpcError(JSONRPC.INVALID_PARAMS, "params.message é obrigatório.");
  const message = params.message;
  const text = extractText(message.parts);
  if (!text) return new RpcError(JSONRPC.INVALID_PARAMS, "A mensagem precisa de ao menos uma part de texto.");
  if (text.length > MAX_TEXT) return new RpcError(JSONRPC.INVALID_PARAMS, "Texto grande demais.");
  const model = chooseModel(params);
  if (!model) return new RpcError(JSONRPC.INVALID_PARAMS, "Modelo desconhecido em metadata.model.");
  const contextId = message.contextId ?? params.contextId;
  if (contextId !== undefined && (typeof contextId !== "string" || !CONTEXT_ID.test(contextId))) {
    return new RpcError(JSONRPC.INVALID_PARAMS, "contextId inválido (até 128 caracteres: letras, números, . _ : -).");
  }
  const messageId = typeof message.messageId === "string" && message.messageId ? message.messageId.slice(0, 128) : crypto.randomUUID();
  return { taskId: crypto.randomUUID(), contextId: contextId ?? crypto.randomUUID(), text, model, userMessageId: messageId };
}

/** id de tasks/get: { id } (v0.3) ou { name: "tasks/<id>" } / { id } (v1.0). */
export function parseGetParams(params: unknown): { id: string; historyLength?: number } | RpcError {
  if (!isRecord(params)) return new RpcError(JSONRPC.INVALID_PARAMS, "params é obrigatório.");
  const raw = typeof params.id === "string" ? params.id : typeof params.name === "string" ? params.name.replace(/^tasks\//, "") : "";
  if (!raw || raw.length > 128) return new RpcError(JSONRPC.INVALID_PARAMS, "params.id é obrigatório.");
  const h = params.historyLength;
  if (h !== undefined && (typeof h !== "number" || !Number.isInteger(h) || h < 0)) return new RpcError(JSONRPC.INVALID_PARAMS, "historyLength inválido.");
  return { id: raw, historyLength: h };
}

export function withHistoryLength(task: A2ATask, historyLength?: number): A2ATask {
  if (historyLength === undefined) return task;
  return { ...task, history: historyLength === 0 ? [] : task.history.slice(-historyLength) };
}

/** Task terminada a partir do pedido e do turno. Erro do modelo → "failed" com a mensagem (sem stack). */
export function buildTask(pedido: PedidoA2A, slug: string, turno: TurnoA2A, now = new Date()): A2ATask {
  const { taskId, contextId } = pedido;
  const user: A2AMessage = { kind: "message", role: "user", messageId: pedido.userMessageId, parts: [{ kind: "text", text: pedido.text }], contextId, taskId };
  const agent: A2AMessage = { kind: "message", role: "agent", messageId: crypto.randomUUID(), parts: [{ kind: "text", text: turno.text }], contextId, taskId };
  return {
    kind: "task",
    id: taskId,
    contextId,
    status: { state: turno.state, timestamp: now.toISOString(), message: agent },
    history: [user, agent],
    artifacts: turno.state === "completed" ? [{ artifactId: crypto.randomUUID(), name: "resposta", parts: [{ kind: "text", text: turno.text }] }] : [],
    metadata: { patientSlug: slug, model: pedido.model },
  };
}

/** Mensagem de erro curta, sem stack. */
export function errorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "erro desconhecido";
  return (raw.split("\n")[0] || "erro desconhecido").slice(0, 300);
}

/** Ferramentas ativas num turno A2A: tira as que pedem aprovação humana (needsApproval) e as da lista fixa. */
export function ferramentasA2A(tools: ToolSet, active: string[]): string[] {
  const bloqueadas = new Set<string>(FERRAMENTAS_COM_APROVACAO);
  return active.filter((name) => !bloqueadas.has(name) && !(tools[name] as { needsApproval?: unknown } | undefined)?.needsApproval);
}

// ---------- handler ----------

type PatientStub = Pick<PatientAgent, "a2aEnviar" | "a2aTask">;

async function patientStub(env: Env, slug: string): Promise<PatientStub> {
  return (await getAgentByName<Env, PatientAgent>(env.PatientAgent, slug)) as unknown as PatientStub;
}

function log(entry: { slug: string; metodo: string; modelo?: string; estado: string; inicio: number }) {
  // Sem texto da mensagem nem da resposta: só metadados.
  const { inicio, ...rest } = entry;
  console.log("a2a", JSON.stringify({ ...rest, ms: Date.now() - inicio }));
}

/** Atende as rotas A2A; null se o caminho não for da A2A. */
export async function handleA2A(request: Request, env: Env, pathname: string): Promise<Response | null> {
  const route = matchA2A(pathname);
  if (!route) return null;
  const inicio = Date.now();
  const { slug } = route;

  if (!isPatientId(slug) || !(await new PatientFiles(env.BUCKET, slug).exists())) {
    return new Response("Paciente não encontrado", { status: 404 });
  }

  const origin = new URL(request.url).origin;
  if (route.card) {
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { allow: "GET" } });
    return Response.json(agentCard(origin, slug), { headers: { "cache-control": "no-store" } });
  }
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405, headers: { allow: "POST" } });

  const raw = await request.text();
  let body: unknown;
  try {
    if (raw.length > MAX_BODY) throw new Error("grande");
    body = JSON.parse(raw);
  } catch {
    log({ slug, metodo: "?", estado: "parse_error", inicio });
    return rpcError(null, JSONRPC.PARSE_ERROR, "JSON inválido.");
  }
  const env0 = parseRpcEnvelope(body);
  if (env0 instanceof RpcError) {
    log({ slug, metodo: "?", estado: "invalid_request", inicio });
    return rpcError(null, env0.code, env0.message);
  }
  const { id, method, params } = env0;
  const metodo = canonicalMethod(method);
  if (!metodo) {
    log({ slug, metodo: method.slice(0, 40), estado: "method_not_found", inicio });
    return rpcError(id, JSONRPC.METHOD_NOT_FOUND, `Método não suportado: ${method.slice(0, 80)}`);
  }

  if (metodo === "tasks/get") {
    const p = parseGetParams(params);
    if (p instanceof RpcError) {
      log({ slug, metodo, estado: "invalid_params", inicio });
      return rpcError(id, p.code, p.message);
    }
    const task = await (await patientStub(env, slug)).a2aTask(p.id);
    log({ slug, metodo, modelo: task?.metadata.model, estado: task ? task.status.state : "not_found", inicio });
    if (!task) return rpcError(id, JSONRPC.TASK_NOT_FOUND, "Task não encontrada.");
    return rpcResult(id, withHistoryLength(task, p.historyLength));
  }

  const pedido = parseSendParams(params);
  if (pedido instanceof RpcError) {
    log({ slug, metodo, estado: "invalid_params", inicio });
    return rpcError(id, pedido.code, pedido.message);
  }
  try {
    const task = await (await patientStub(env, slug)).a2aEnviar(pedido);
    log({ slug, metodo, modelo: pedido.model, estado: task.status.state, inicio });
    return rpcResult(id, task);
  } catch (err) {
    log({ slug, metodo, modelo: pedido.model, estado: "internal_error", inicio });
    return rpcError(id, JSONRPC.INTERNAL_ERROR, errorText(err));
  }
}
