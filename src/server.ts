import { getAgentByName, routeAgentRequest } from "agents";
import { streamText } from "ai";
import { WorkerEntrypoint } from "cloudflare:workers";
import { lccPort } from "./lcc";

import { handleA2A } from "./a2a";
import {
  ROTULO_TIPO,
  TIPOS_ARQUIVO,
  guardarArquivo,
  lerArquivo,
  listarArquivos,
  moverArquivo,
  type ArquivoGuardado,
  type ItemArquivo,
  type PedidoGuardar,
  type TipoArquivo,
} from "./arquivos";

import { pastasAlteradas } from "./conferencia";
import { isPatientId, listPatients } from "./context";
import { parseMessages } from "./messages";
import { MODELS, isGemini, parseModel } from "./models";
import { PatientFiles } from "./patient-files";
import { logPath } from "./files-api";
import { handleApi } from "./routes";
import { anthropicEvents, modelEvents } from "./stream";
import { criarModeloGemini, ferramentasDePesquisaGemini } from "./vertex";

import type { PatientAgent } from "./patient-agent";

export { PatientAgent } from "./patient-agent";

const SEARCH_PROMPT = `Você é o assistente clínico do Dr. Gustavo, psiquiatra. Responde a partir de trechos do wai-bucket fornecidos em <contexto>.
- Use o contexto como fonte principal. Se a resposta não estiver nele, diga claramente que não encontrou.
- Não invente dados clínicos, datas, doses nem nomes.
- Responda em português do Brasil, de forma direta, em Markdown simples.
- Cite o arquivo de origem entre colchetes.`;

function vertexTextStream(textStream: AsyncIterable<string>, meta: Record<string, unknown>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const sse = (e: { type: string; [k: string]: unknown }) => encoder.encode(`data: ${JSON.stringify(e)}\n\n`);
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(sse({ type: "meta", ...meta }));
      try {
        for await (const chunk of textStream) {
          if (chunk) controller.enqueue(sse({ type: "delta", text: chunk }));
        }
      } catch (err) {
        controller.enqueue(sse({ type: "error", message: err instanceof Error ? err.message : "unknown" }));
      }
      controller.enqueue(sse({ type: "done" }));
      controller.close();
    },
  });
}

// Busca geral (sem paciente): AI Search + modelo escolhido, em streaming.
async function ask(env: Env, request: Request): Promise<Response> {
  const body = (await request.json().catch(() => null)) as { model?: unknown } | null;
  const messages = parseMessages(body);
  const modelKey = parseModel(body?.model);
  if (!messages || !modelKey) return Response.json({ error: "Pedido inválido." }, { status: 400 });

  const result = await env.DOCS.search({ messages, ai_search_options: { retrieval: { max_num_results: 10 } } });
  const chunks = result.chunks ?? [];
  const context = chunks.map((c) => `<trecho arquivo="${c.item?.key ?? "?"}">\n${c.text}\n</trecho>`).join("\n\n");
  const sources = [...new Set(chunks.map((c) => c.item?.key).filter((k): k is string => !!k))];
  const systemContent = `${SEARCH_PROMPT}\n\n<contexto>\n${context}\n</contexto>`;

  // Gemini direto no Vertex AI (aiplatform.googleapis.com), como no dr-doctor, com pesquisa na web na conversa.
  if (isGemini(modelKey)) {
    const { textStream } = streamText({
      model: criarModeloGemini(env, modelKey),
      system: systemContent,
      messages: messages.map((m) => ({ role: m.role, content: m.content })),
      tools: ferramentasDePesquisaGemini(),
    });
    return new Response(vertexTextStream(textStream, { model: modelKey, sources }), {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const modelId = MODELS[modelKey].id;
  const aiRun = env.AI as unknown as { run: (model: string, input: unknown, options: { gateway: { id: string } }) => Promise<unknown> };

  // Anthropic não aceita role "system" dentro de messages; system vai em campo separado.
  if (modelId.startsWith("anthropic/")) {
    const upstream = await aiRun.run(
      modelId,
      { system: systemContent, messages, stream: true, max_tokens: 256_000 },
      { gateway: { id: "voither" } },
    );
    return new Response(anthropicEvents(upstream as unknown as ReadableStream<Uint8Array>, { model: modelKey, sources }), {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  }

  // xAI (Grok) é OpenAI-compatible: system pode ir em messages.
  if (modelId.startsWith("xai/")) {
    const upstream = await aiRun.run(
      modelId,
      { messages: [{ role: "system", content: systemContent }, ...messages], stream: true, max_tokens: 256_000 },
      { gateway: { id: "voither" } },
    );
    return new Response(modelEvents(upstream as unknown as ReadableStream<Uint8Array>, { model: modelKey, sources }), {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  }

  const upstream = await aiRun.run(
    modelId,
    {
      messages: [{ role: "system", content: systemContent }, ...messages],
      stream: true,
      max_tokens: 256_000,
      reasoning_effort: "high",
    },
    { gateway: { id: "voither" } },
  );
  return new Response(modelEvents(upstream as unknown as ReadableStream<Uint8Array>, { model: modelKey, sources }), {
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
  });
}

// Só cria/acorda um PatientAgent para uma pasta de paciente que existe.
async function guardPatient(_request: Request, route: { name: string }, env: Env): Promise<Response | void> {
  if (!isPatientId(route.name) || !(await new PatientFiles(env.BUCKET, route.name).exists())) {
    return new Response("Paciente não encontrado", { status: 404 });
  }
}

// Duas rodadas do cron (3 h cada) mais folga: se uma rodada falhar, a seguinte ainda pega a pasta.
const JANELA_CONFERENCIA_MS = 7 * 60 * 60 * 1000;

/** O PatientAgent de cada pasta que teve arquivo novo confere a própria pasta. Log só com contagens. */
async function conferirPastas(env: Env): Promise<void> {
  const slugs = (await pastasAlteradas(env.BUCKET, Date.now() - JANELA_CONFERENCIA_MS)).filter(isPatientId);
  let ok = 0;
  let falhas = 0;
  let acoes = 0;
  let pendencias = 0;
  for (const slug of slugs) {
    try {
      const agent = await getAgentByName<Env, PatientAgent>(env.PatientAgent, slug);
      const r = await agent.conferir();
      ok += 1;
      acoes += r.feito.length;
      pendencias += r.pendencias.length;
    } catch {
      falhas += 1;
    }
  }
  console.log("conferencia_pastas", JSON.stringify({ pastas: slugs.length, ok, falhas, acoes, pendencias }));
}

const worker = {
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(conferirPastas(env));
  },
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    try {
      const api = await handleApi(request, env, pathname);
      if (api) return api;
      if (pathname.startsWith("/agents/")) {
        // A2A (JSON-RPC) antes do roteamento do Agents SDK; o handler faz o mesmo guard de paciente.
        const a2a = await handleA2A(request, env, pathname);
        if (a2a) return a2a;
        const agent = await routeAgentRequest(request, env, {
          onBeforeConnect: (req, route) => guardPatient(req, route, env),
          onBeforeRequest: (req, route) => guardPatient(req, route, env),
        });
        return agent ?? new Response("Not found", { status: 404 });
      }
      if (request.method === "GET" && pathname === "/api/patients")
        return Response.json(await listPatients(env.BUCKET), { headers: { "cache-control": "no-store" } });
      if (request.method === "GET" && pathname === "/api/models")
        return Response.json(Object.entries(MODELS).map(([key, m]) => ({ key, label: m.label })));
      if (request.method === "POST" && pathname === "/api/ask") return await ask(env, request);
    } catch (err) {
      console.error("request_failed", logPath(pathname), err instanceof Error ? err.stack || err.message : "unknown");
      return Response.json({ error: "Falha ao processar o pedido." }, { status: 502 });
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;

// Entrypoint RPC worker-to-worker (wsa e outros). Confiança = service binding.
export class WskRPC extends WorkerEntrypoint<Env> {
  fetch(request: Request): Promise<Response> {
    return worker.fetch(request as unknown as Parameters<typeof worker.fetch>[0], this.env);
  }
  listPatients(): Promise<{ id: string; label: string }[]> {
    return listPatients(this.env.BUCKET);
  }

  // Apotheca (PrescriberAgent): dados para a receita e perguntas ao PatientAgent de cada paciente.
  async dadosParaReceita(slug: string) {
    if (!isPatientId(slug)) return null;
    return (await getAgentByName<Env, PatientAgent>(this.env.PatientAgent, slug)).dadosParaReceita();
  }
  async buscarPaciente(termo: string): Promise<{ slug: string; nome: string; cpf: string | null }[]> {
    const c = (this.env as unknown as { CLIENTES?: { search(q: string): Promise<{ slug: string; nome: string; cpf: string }[]> } }).CLIENTES;
    if (!c || !String(termo ?? "").trim()) return [];
    return (await c.search(String(termo).slice(0, 120))).slice(0, 10).map((a) => ({ slug: a.slug, nome: a.nome, cpf: a.cpf || null }));
  }
  async perguntarAoPaciente(slug: string, pergunta: string): Promise<string> {
    if (!isPatientId(slug)) return "Paciente não encontrado.";
    return (await getAgentByName<Env, PatientAgent>(this.env.PatientAgent, slug)).perguntaDoApotheca(String(pergunta ?? ""));
  }
  models(): { key: string; label: string }[] {
    return Object.entries(MODELS).map(([key, m]) => ({ key, label: m.label }));
  }
  // Pasta arquivos/ do paciente (src/arquivos.ts). O PatientAgent é o dono da gravação:
  // dr-clientes (ClienteAgent), dr-doctor (DoctorAgent) e wrp gravam por aqui.
  tiposArquivo(): { tipo: TipoArquivo; rotulo: string }[] {
    return TIPOS_ARQUIVO.map((tipo) => ({ tipo, rotulo: ROTULO_TIPO[tipo] }));
  }
  guardarArquivo(p: PedidoGuardar): Promise<ArquivoGuardado> {
    return guardarArquivo(this.env, p);
  }
  listarArquivos(slug: string, tipo?: string): Promise<ItemArquivo[]> {
    return listarArquivos(this.env, slug, tipo);
  }
  moverArquivo(slug: string, key: string, tipoDestino: string, origem?: string) {
    return moverArquivo(this.env, slug, key, tipoDestino, origem);
  }
  lerArquivo(slug: string, key: string) {
    return lerArquivo(this.env, slug, key);
  }
  /** Estado do LCC visto pelo WSK. */
  async lccStatus(): Promise<Record<string, unknown>> {
    const l = lccPort(this.env);
    if (!l) return { ok: false, error: "binding LCC ausente" };
    try { return { ok: true, detail: await l.status() }; } catch (e) { return { ok: false, error: String(e).slice(0, 300) }; }
  }
}

export default worker;
