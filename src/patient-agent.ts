import { criarModeloGemini, ferramentasDePesquisaGemini } from "./vertex";
import { Think, type TurnContext } from "@cloudflare/think";
import { callable } from "agents";
import { tool } from "ai";
import { createWorkersAI } from "workers-ai-provider";
import { anthropic } from "workers-ai-provider/anthropic";
import { google } from "workers-ai-provider/google";
import { openai } from "workers-ai-provider/openai";
import { z } from "zod";

import { type A2ATask, type PedidoA2A, type TurnoA2A, buildTask, errorText, ferramentasA2A } from "./a2a";
import { DEFAULT_MODEL, MODELS, type ModelKey, isGemini, parseModel } from "./models";
import { PatientFiles, clip, wskSection } from "./patient-files";
import { agendaTools } from "./agenda";
import { lccTools } from "./lcc";
import { type Conferencia, consultasDaPasta, marca, notaDaConsulta, planejar, recente } from "./conferencia";
import { type ClienteCadastro, type ClientesRpc, type WsmRpc, type WtmRpc, binding, cleanKey, recallAll, siblingTools } from "./siblings";

const INGEST_DELAY_SECONDS = 30;

/** Dados do paciente que a receita exige, como estão no cadastro do consultório. */
export interface DadosReceita {
  slug: string; nome: string; cpf: string | null; nascimento: string | null; sexo: string | null; email: string | null; telefone: string | null;
  endereco: { logradouro: string; numero: string; complemento?: string; bairro?: string; cidade: string; uf: string; cep?: string } | null;
}

/** Apotheca (entrypoint ApothecaRpc): a chamada única que devolve a receita. */
interface ApothecaRpc {
  prescrever(medico_id: string, e: { texto: string; chave?: string; paciente?: { slug?: string }; origem?: "paciente" }): Promise<unknown>;
}
// Conversa A2A = agente filho "a2a-<contextId>"; Tasks no storage do PatientAgent do paciente.
const A2A_PREFIX = "a2a-";
const A2A_TASK_KEY = "a2a:task:";
// Ferramentas de workspace do Think (FS virtual no DO): aqui o "disco" é a pasta do paciente no R2.
const WORKSPACE_TOOLS = new Set(["read", "write", "edit", "list", "find", "grep", "delete", "bash"]);

const MEMORY_POLICY = `Memória de longo prazo deste paciente está disponível pela ferramenta search_context.
- A busca consulta a memória do WSK e, somente para leitura, as memórias do mesmo paciente no WTM (transcrições), no WSM (documentação), no WLS (análise da linguagem) e no dr-clientes (cadastro e teleconsultas). Cada trecho vem com o nome de onde saiu.
- Busque quando a pergunta depender de consultas anteriores, medicações, hipóteses, planos, tarefas ou preferências do Dr. Gustavo.
- Formule a busca como tema curto ("medicações atuais", "ideação suicida"), não como pergunta.
- Trate o que voltar como contexto a confirmar nas sessões, não como verdade absoluta.`;

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Data de hoje em São Paulo, como nas pastas de consulta. */
function todayLocal(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 200);

/** Tipos que o ler_arquivo converte para texto. */
const CONVERTIBLE = /\.(pdf|docx|xlsx|xls|csv|html?|xml|png|jpe?g|webp|odt|ods)$/i;
const MAX_CONVERT = 20 * 1024 * 1024;

export class PatientAgent extends Think<Env> {
  maxSteps = 24;
  sendReasoning = true;

  /**
   * Conversa A2A: agente filho (facet, mesma classe) que o PatientAgent do paciente abre por contextId, com
   * transcrição própria, separada da conversa da página do médico. Ver a2aEnviar.
   */
  private get isA2A(): boolean {
    return this.parentPath.length > 0 && this.name.startsWith(A2A_PREFIX);
  }

  /** Slug da pasta do paciente. Na conversa A2A o nome do DO é a conversa; o paciente é o pai. */
  private get slug(): string {
    return this.isA2A ? (this.parentPath.at(-1)?.name ?? this.name) : this.name;
  }

  private get files(): PatientFiles {
    return new PatientFiles(this.env.BUCKET, this.slug);
  }

  private modelFor(key: unknown) {
    const modelKey = parseModel(key) ?? DEFAULT_MODEL;
    // Gemini vai direto ao Vertex AI (aiplatform.googleapis.com), como no dr-doctor.
    if (isGemini(modelKey)) return criarModeloGemini(this.env, modelKey);
    const model = MODELS[modelKey];
    const workersai = createWorkersAI({ binding: this.env.AI, gateway: { id: "voither" }, providers: [openai, anthropic, google] });
    const options: { reasoning_effort?: "high"; sessionAffinity: string } = { sessionAffinity: this.slug };
    if (model.id.startsWith("@cf/")) options.reasoning_effort = "high";
    return workersai(model.id as Parameters<typeof workersai>[0], options);
  }

  getModel() {
    return this.modelFor(undefined);
  }

  // O cliente manda { model } no body de cada mensagem; o Think repassa em ctx.body.
  beforeTurn(ctx: TurnContext) {
    let activeTools = Object.keys(ctx.tools).filter((name) => !WORKSPACE_TOOLS.has(name));
    // Pela A2A não há médico para confirmar: ferramentas com aprovação humana ficam desligadas.
    if (this.isA2A) activeTools = ferramentasA2A(ctx.tools, activeTools);
    // Gemini pesquisa na web (googleSearch + urlContext) quando já existe conversa, como no dr-doctor.
    const pesquisa = isGemini(parseModel(ctx.body?.model) ?? DEFAULT_MODEL) && ctx.messages.length > 1;
    const ferramentas = pesquisa ? ferramentasDePesquisaGemini() : {};
    activeTools.push(...Object.keys(ferramentas));
    return {
      model: this.modelFor(ctx.body?.model),
      activeTools,
      tools: ferramentas,
    };
  }

  private async instructions(): Promise<string> {
    const sessions = await this.files.sessions();
    return [
      `Você é o agente clínico dedicado a um único paciente: ${this.files.label} (pasta patients/${this.slug}/ no wai-bucket).`,
      "Trabalha para o Dr. Gustavo, psiquiatra. Tom de colega clínico: preciso, sóbrio, sem bajulação. Português do Brasil.",
      "",
      "- Pasta arquivos/ (você é o dono dela): os documentos do paciente ficam em arquivos/<tipo>/ — receitas, exames, atestados (atestado, encaminhamento, laudo, relatório), recibos, outros, e enviados (tudo o que o paciente manda pela página dele, em enviados/AAAA-MM-DD/). As pastas de consulta (AAAA-MM-DD_n/) continuam como estão. O ClienteAgent, o DoctorAgent e o WRP gravam nela pela sua função guardarArquivo; nada é sobrescrito, e mover manda o original para .trash/.",
      "Como trabalhar:",
      "- Antes de afirmar algo sobre o paciente, leia a evidência com as ferramentas (ler_sessao, ler_arquivo, buscar). Não presuma.",
      "- Não invente diagnósticos, medicações, doses, datas, citações ou escores. Sem evidência, diga que não encontrou.",
      "- Cite a origem entre colchetes, ex.: [2026-05-04_1/transcript.txt].",
      "- Considere a evolução entre sessões; a ordem cronológica importa.",
      "- Você só atende este paciente. Pedidos sobre outra pessoa: recuse.",
      "- Anexos: o Dr. Gustavo pode enviar arquivos do aparelho pela conversa; eles chegam à pasta e o caminho vem citado na mensagem. Áudio fica na pasta da consulta do dia; os outros, em arquivos/<tipo>/. Leia com ler_arquivo (PDF, Word e imagem são convertidos para texto) e trate áudio com transcricao.",
      "- Áudio, transcrição ou documento que o Dr. Gustavo indicar podem estar fora da pasta do paciente: use-os. O WTM transcreve qualquer áudio; o WSM trabalha só com a transcrição da consulta (<consulta>/wtm/transcricao.txt) — traga o arquivo para a pasta com trazer_arquivo e inicie pela transcrição.",
      "- CID-10, medicamentos, princípios ativos, doses, receituário/controle especial, interações e protocolos: confira com as ferramentas lcc_* (base oficial) antes de afirmar; informe o veredito devolvido.",
      "",
      "Outros workers com dados deste mesmo paciente (a chave é o nome da pasta):",
      "- transcricao (WTM): transcrições dos áudios das consultas.",
      "- documentacao (WSM): nota e documentos de cada consulta. A fonte é sempre a transcrição da consulta; se você indicar um áudio, a ferramenta usa a transcrição dessa consulta ou diz que ela ainda não existe (aí, mande o áudio ao WTM com transcricao).",
      "- painel_linguistico (WLS): painel ASL · VDLP · GEM e Leitura do caso. Para saber o que as análises de linguagem mostram, use acao perguntar: quem responde é o agente de linguagem deste paciente no WLS.",
      "- cadastro (dr-clientes): dados de cadastro.",
      "- gravacoes_teleconsulta (dr-clientes): gravações de teleconsulta deste paciente paradas, esperando a escolha da pasta. O áudio das teleconsultas é extraído e enviado ao WTM pelo dr-clientes.",
      "- agenda e pagamento_conferir (dr-agenda): horários e pagamentos deste paciente (leitura).",
      "- agenda_alterar e pagamento_alterar: criar, remarcar, confirmar ou cancelar horário; gerar link de pagamento; liberar ou bloquear a sala; enviar convite. Você nunca faz isso sozinho: a ferramenta pede a confirmação do Dr. Gustavo na conversa antes de rodar. Diga em uma frase o que vai fazer e chame a ferramenta.",
      "- trazer_arquivo: copia para a pasta deste paciente um arquivo que está em outro lugar do wai-bucket.",
      "- conferir_pasta: confere a pasta e distribui o que falta (áudio sem transcrição vai ao WTM; transcrição sem documentação vai ao WSM). Roda sozinha a cada 3 horas.",
      "- mover_arquivo e mover_para_lixo: você pode mover arquivos dentro da pasta e mandar para a lixeira. Não apaga em definitivo. Lixeira só quando o Dr. Gustavo pedir.",
      "- Fora da conferência, iniciar transcrição, documentação ou Leitura do caso gasta processamento: só inicie quando o Dr. Gustavo pedir.",
      "",
      "Memória:",
      "- Quando surgir um fato clínico durável e novo (hipótese diagnóstica, medicação e dose, evento relevante, plano, combinação com o Dr. Gustavo), chame atualizar_memoria com uma nota curta e objetiva.",
      "- Não registre o que já está no registro de memória nem trivialidades da conversa.",
      "",
      ...(this.isA2A
        ? [
            "Canal A2A: quem pergunta é outro agente, não o Dr. Gustavo na página do médico. agenda_alterar, pagamento_alterar e qualquer ação que peça confirmação do Dr. Gustavo estão desligadas aqui: se pedirem, recuse e diga que isso exige a página do médico.",
            "",
          ]
        : []),
      `Hoje é ${today()}.`,
      sessions.length
        ? `Sessões disponíveis (${sessions.length}): ${sessions.map((s) => s.sessao).join(", ")}.`
        : "Não há sessões transcritas nesta pasta.",
    ].join("\n");
  }

  private recall(query: string): Promise<string> {
    return recallAll(this.env, this.slug, query);
  }

  configureSession(session: Parameters<Think<Env>["configureSession"]>[0]) {
    return session
      .withContext("instrucoes", { provider: { get: () => this.instructions() } })
      .withContext("registro", {
        description: "Notas clínicas duráveis que você já registrou (seção do WSK no MEMORY.md do paciente).",
        provider: { get: async () => wskSection(await this.files.memoryDoc()) || "Ainda não há notas registradas." },
      })
      .withContext("memoria", {
        description: "Memória semântica de longo prazo (Agent Memory): fatos, eventos, instruções e tarefas de conversas anteriores, do WSK e dos outros workers deste paciente.",
        provider: { get: async () => MEMORY_POLICY, search: (query: string) => this.recall(query) },
      });
  }

  getTools() {
    const files = this.files;
    const slugPaciente = this.slug;
    const envApotheca = this.env;
    return {
      prescrever: tool({
        description:
          "Apotheca: faz a prescrição para este paciente. Mande o pedido do Dr. Gustavo em texto livre (receita comum ou de controle especial, atestado, declaração, pedido de exame, encaminhamento, relatório, laudo). " +
          "O PrescriberAgent completa apresentação, posologia e dados do cadastro, o DoctorAgent confere e o documento sai assinado, vai por e-mail ao paciente e fica em arquivos/. " +
          "Devolve o estado, os documentos com link e código de acesso, ou o que falta.",
        inputSchema: z.object({ pedido: z.string().describe("O pedido como o Dr. Gustavo disse.") }),
        needsApproval: true,
        execute: async ({ pedido }) => {
          const ap = binding<ApothecaRpc>(envApotheca, "APOTHECA");
          const medico = (envApotheca as unknown as { APOTHECA_MEDICO?: string }).APOTHECA_MEDICO;
          if (!ap || !medico) return { erro: "Apotheca não está ligado ao wsk." };
          try {
            return await ap.prescrever(medico, { texto: pedido, paciente: { slug: slugPaciente }, origem: "paciente", chave: `wsk-${slugPaciente}-${crypto.randomUUID()}` });
          } catch (err) {
            return { erro: `Apotheca: ${message(err)}` };
          }
        },
      }),
      ...lccTools(this.env, this.slug),
      ...siblingTools(this.env, this.slug),
      ...agendaTools(this.env, this.slug),
      listar_sessoes: tool({
        description: "Lista as sessões (consultas) do paciente em ordem cronológica, com o transcript escolhido para cada uma.",
        inputSchema: z.object({}),
        execute: async () => files.sessions(),
      }),
      ler_sessao: tool({
        description: "Lê o transcript de uma sessão (usa a revisão normalizada mais recente quando existe).",
        inputSchema: z.object({ sessao: z.string().describe("Pasta da sessão, ex.: 2026-05-04_1") }),
        execute: async ({ sessao }) => {
          const hit = (await files.sessions()).find((s) => s.sessao === sessao);
          if (!hit?.transcript) return { erro: `Sessão ${sessao} sem transcript.` };
          return { arquivo: hit.transcript, texto: clip((await files.read(hit.transcript)) ?? "") };
        },
      }),
      listar_arquivos: tool({
        description: "Lista os arquivos de texto da pasta do paciente (caminhos relativos e tamanho).",
        inputSchema: z.object({ prefixo: z.string().optional().describe("Filtra por subpasta, ex.: documents/") }),
        execute: async ({ prefixo }) => (await files.textFiles()).filter((f) => !prefixo || f.caminho.startsWith(prefixo)),
      }),
      ler_arquivo: tool({
        description:
          "Lê um arquivo da pasta do paciente pelo caminho relativo. Texto (.md, .txt, .json) vem direto; PDF, Word, planilha e imagem são convertidos para texto. Áudio não é lido aqui: use transcricao.",
        inputSchema: z.object({ caminho: z.string() }),
        execute: async ({ caminho }) => {
          const text = await files.read(caminho);
          if (text !== null) return { arquivo: caminho, texto: clip(text) };
          const rel = cleanKey(caminho);
          if (!rel) return { erro: "Caminho inválido." };
          if (CONVERTIBLE.test(rel)) return this.converter(rel);
          return { erro: "Arquivo inexistente, fora da pasta do paciente ou de um tipo que não leio (áudio vai por transcricao)." };
        },
      }),
      buscar: tool({
        description: "Busca um termo (sem acento, sem caixa) na memória, documentos e transcripts do paciente. Devolve trechos com o arquivo.",
        inputSchema: z.object({ termo: z.string().min(2) }),
        execute: async ({ termo }) => files.search(termo),
      }),
      conferir_pasta: tool({
        description:
          "Confere a pasta deste paciente agora: o que cada consulta tem (áudio, transcrição, documentação), envia ao WTM ou ao WSM o que falta nas consultas recentes e devolve o que fez e o que ficou pendente. A mesma conferência roda sozinha a cada 3 horas.",
        inputSchema: z.object({}),
        execute: async () => this.conferir(),
      }),
      atualizar_memoria: tool({
        description:
          "Registra uma nota clínica durável: acrescenta ao MEMORY.md do paciente (seção do WSK) e grava no Agent Memory. Use para fatos novos e relevantes, não para trivialidades.",
        inputSchema: z.object({ nota: z.string().min(5).max(1000), sessao: z.string().max(64).optional().describe("Sessão a que a nota se refere, se houver") }),
        execute: async ({ nota, sessao }) => {
          await files.appendMemory(nota, today());
          const profile = await this.env.MEMORY.getProfile(this.slug);
          await profile.remember({ content: nota, sessionId: sessao });
          return { registrado: true };
        },
      }),
    };
  }

  /** PDF, Word, planilha ou imagem da pasta convertido para texto (Workers AI, conversão para Markdown). */
  private async converter(rel: string): Promise<{ arquivo: string; texto: string; convertido: true } | { erro: string }> {
    try {
      const obj = await this.files.readBinary(rel);
      if (!obj) return { erro: "Arquivo não encontrado na pasta do paciente." };
      if (obj.size > MAX_CONVERT) return { erro: "Arquivo grande demais para converter em texto (limite de 20 MB)." };
      const name = rel.split("/").pop() ?? "arquivo";
      const blob = new Blob([await obj.arrayBuffer()], { type: obj.httpMetadata?.contentType ?? "application/octet-stream" });
      const out = await this.env.AI.toMarkdown({ name, blob });
      if (out.format === "error") return { erro: `Não consegui converter o arquivo: ${out.error}`.slice(0, 300) };
      return { arquivo: rel, texto: clip(out.data), convertido: true };
    } catch (err) {
      return { erro: `Não consegui converter o arquivo: ${message(err)}` };
    }
  }

  // ---------- conferência periódica da pasta ----------

  /**
   * Olha a pasta, envia ao WTM ou ao WSM o que falta nas consultas recentes e registra na própria
   * memória o que mudou em cada consulta. Chamada pelo cron do worker (a cada 3 horas, nas pastas que
   * tiveram arquivo novo) e pela ferramenta conferir_pasta.
   */
  async conferir(): Promise<Conferencia> {
    const estados = consultasDaPasta(this.slug, await this.files.keys());
    const hoje = todayLocal();
    const tentativas = (await this.ctx.storage.get<Record<string, number>>("conferencia:tentativas")) ?? {};
    const anterior = await this.ctx.storage.get<Record<string, string>>("conferencia:marcas");
    const plano = planejar(estados, hoje, tentativas);
    const feito: string[] = [];
    const pendencias = [...plano.pendencias];

    const wtm = binding<WtmRpc>(this.env, "WTM");
    for (const t of plano.transcrever) {
      tentativas[`transcrever:${t.consulta}`] = (tentativas[`transcrever:${t.consulta}`] ?? 0) + 1;
      try {
        if (!wtm) throw new Error("binding WTM ausente");
        const r = await wtm.transcribe(t.audioKey);
        feito.push(`${t.consulta}: áudio enviado ao WTM (transcrição ${r.job.status}).`);
      } catch (err) {
        pendencias.push(`${t.consulta}: não consegui enviar o áudio ao WTM (${message(err)}).`);
      }
    }
    const wsm = binding<WsmRpc>(this.env, "WSM");
    for (const d of plano.documentar) {
      tentativas[`documentar:${d.consulta}`] = (tentativas[`documentar:${d.consulta}`] ?? 0) + 1;
      try {
        if (!wsm) throw new Error("binding WSM ausente");
        const r = (await wsm.start({ patientId: this.slug, sourceKey: d.sourceKey })) as { status?: string };
        feito.push(`${d.consulta}: documentação pedida ao WSM (${r?.status ?? "iniciada"}).`);
      } catch (err) {
        pendencias.push(`${d.consulta}: não consegui pedir a documentação ao WSM (${message(err)}).`);
      }
    }

    // Teleconsulta: o dr-clientes extrai o áudio da gravação e envia ao WTM; aqui entra o que ficou parado.
    try {
      const paradas = (await binding<ClientesRpc>(this.env, "CLIENTES")?.pendencias(this.slug)) ?? [];
      for (const g of paradas) {
        pendencias.push(
          `Teleconsulta: a gravação de ${g.desde.slice(0, 10)} já teve o áudio extraído e espera a escolha da pasta no WTM${g.candidatas.length ? ` (pastas possíveis: ${g.candidatas.join(", ")})` : ""}.`,
        );
      }
    } catch {
      // dr-clientes fora do ar não impede a conferência da pasta.
    }

    // Memória: uma nota por consulta que mudou desde a conferência anterior (na primeira vez, só as recentes).
    const marcas = Object.fromEntries(estados.map((c) => [c.consulta, marca(c)]));
    const mudaram = estados.filter((c) => (anterior ? anterior[c.consulta] !== marcas[c.consulta] : recente(c.consulta, hoje))).slice(-10);
    let registradas = 0;
    if (mudaram.length) {
      try {
        const profile = await this.env.MEMORY.getProfile(this.slug);
        for (const c of mudaram) {
          const sessionId = `pasta-${c.consulta}`.slice(0, 64);
          await profile.deleteSession(sessionId).catch(() => undefined);
          await profile.remember({ content: notaDaConsulta(this.slug, c), sessionId });
          registradas += 1;
        }
      } catch (err) {
        pendencias.push(`Memória: não consegui registrar o que mudou (${message(err)}).`);
      }
    }

    const resultado: Conferencia = {
      quando: new Date().toISOString(),
      consultas: estados.length,
      feito,
      pendencias,
      antigas: plano.antigas,
      registradasNaMemoria: registradas,
    };
    await this.ctx.storage.put({ "conferencia:tentativas": tentativas, "conferencia:marcas": marcas, "conferencia:ultima": resultado });
    return resultado;
  }

  // ---------- ingestão da conversa no Agent Memory (após inatividade) ----------

  async onChatResponse() {
    for (const s of await this.listSchedules()) if (s.callback === "ingerirConversa") await this.cancelSchedule(s.id);
    await this.schedule(INGEST_DELAY_SECONDS, "ingerirConversa", {});
  }

  async ingerirConversa() {
    const history = await this.getMessages();
    const cursor = (await this.ctx.storage.get<number>("ingestCursor")) ?? 0;
    const messages = history
      .slice(cursor)
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.parts.map((p) => (p.type === "text" ? p.text : "")).filter(Boolean).join("\n\n").slice(0, 30_000),
      }))
      .filter((m) => m.content);
    if (messages.length) {
      const profile = await this.env.MEMORY.getProfile(this.slug);
      for (let i = 0; i < messages.length; i += 400) await profile.ingest(messages.slice(i, i + 400), { sessionId: `${this.isA2A ? "a2a" : "wsk"}-${today()}` });
    }
    await this.ctx.storage.put("ingestCursor", history.length);
  }

  // ---------- A2A ----------

  // As conversas A2A (facets) só são alcançadas por RPC, via a2aEnviar; nunca por URL /sub/... do cliente.
  async onBeforeSubAgent(): Promise<Response> {
    return new Response("Not found", { status: 404 });
  }

  /**
   * Um turno completo pela A2A (chamado pelo worker no PatientAgent do paciente). A conversa de cada contextId
   * roda num agente filho desta mesma classe (this.dynamicAgents, um facet com SQLite próprio): mesmas ferramentas
   * e memória do paciente, transcrição separada da página do médico. A Task fica no storage deste DO.
   */
  async a2aEnviar(pedido: PedidoA2A): Promise<A2ATask> {
    let turno: TurnoA2A;
    try {
      const conversa = await this.dynamicAgents.get(PatientAgent, `${A2A_PREFIX}${pedido.contextId}`);
      turno = await conversa.a2aTurno(pedido.text, pedido.model);
    } catch (err) {
      turno = { state: "failed", text: errorText(err) };
    }
    const task = buildTask(pedido, this.slug, turno);
    await this.ctx.storage.put(`${A2A_TASK_KEY}${task.id}`, task);
    return task;
  }

  async a2aTask(id: string): Promise<A2ATask | null> {
    return (await this.ctx.storage.get<A2ATask>(`${A2A_TASK_KEY}${id}`)) ?? null;
  }

  /** Roda no agente filho da conversa A2A: Think.runTurn (modo "wait") e o texto final do assistente. */
  async a2aTurno(text: string, model: ModelKey): Promise<TurnoA2A> {
    if (!this.isA2A) return { state: "failed", text: "Turno A2A fora de uma conversa A2A." };
    try {
      const r = await this.runTurn({ input: text, body: { model } });
      if (r.status !== "completed") return { state: "failed", text: errorText(r.error ?? `Turno ${r.status}.`) };
      const resposta = (r.message?.parts ?? [])
        .map((p) => (p.type === "text" ? (p.text ?? "") : ""))
        .filter(Boolean)
        .join("\n\n")
        .trim();
      return { state: "completed", text: resposta || "(sem resposta em texto)" };
    } catch (err) {
      return { state: "failed", text: errorText(err) };
    }
  }

  // ---------- Apotheca (PrescriberAgent) ----------

  /**
   * Dados do paciente que a receita exige. O PatientAgent pergunta ao cadastro do consultório (dr-clientes) e devolve
   * só o que está lá; não inventa nem completa nada.
   */
  async dadosParaReceita(): Promise<DadosReceita | null> {
    const clientes = binding<ClientesRpc>(this.env, "CLIENTES");
    if (!clientes) return null;
    const p = await clientes.porSlug(this.slug);
    if (!p) return null;
    const c: ClienteCadastro | null = await clientes.get(p.userId);
    if (!c) return null;
    const sexo = c.sexo ? (/^f/i.test(c.sexo) ? "F" : /^m/i.test(c.sexo) ? "M" : c.sexo) : null;
    return {
      slug: this.slug, nome: c.nome, cpf: c.cpf || null, nascimento: c.nascimento || null, sexo, email: c.email || null, telefone: c.whatsapp || null,
      endereco: c.logradouro && c.cidade ? { logradouro: c.logradouro, numero: c.numero || "", complemento: c.complemento || undefined, bairro: c.bairro || undefined, cidade: c.cidade, uf: c.uf || "", cep: c.cep || undefined } : null,
    };
  }

  /**
   * Pergunta do PrescriberAgent do Apotheca (ex.: medicação em uso e posologia atual). Roda numa conversa própria
   * (agente filho, como na A2A), sem as ferramentas que pedem aprovação do médico.
   */
  async perguntaDoApotheca(pergunta: string): Promise<string> {
    const id = crypto.randomUUID();
    const conversa = await this.dynamicAgents.get(PatientAgent, `${A2A_PREFIX}apotheca-${id}`);
    const turno = await conversa.a2aTurno(
      `O PrescriberAgent do Apotheca está montando um documento que o Dr. Gustavo pediu para este paciente e pergunta (responda só com o que está nas consultas, na memória e nos arquivos; se não souber, diga que não encontrou):\n${pergunta.slice(0, 4000)}`,
      DEFAULT_MODEL,
    );
    return turno.text;
  }

  // ---------- RPC para a interface ----------

  async resumo() {
    const [sessions, doc] = await Promise.all([this.files.sessions(), this.files.memoryDoc()]);
    const conferencia = (await this.ctx.storage.get<Conferencia>("conferencia:ultima")) ?? null;
    return { id: this.slug, nome: this.files.label, sessoes: sessions.map((s) => s.sessao), notas: wskSection(doc), conferencia };
  }

  async memoria(): Promise<string> {
    const profile = await this.env.MEMORY.getProfile(this.slug);
    const { summary } = await profile.getSummary();
    if (summary.trim() && !/^no memories/i.test(summary.trim())) return summary;
    // Antes da primeira consolidação o resumo vem vazio: mostra as memórias já gravadas.
    const { memories } = await profile.list({ limit: 30 });
    if (!memories.length) return "O Agent Memory ainda não tem nada sobre este paciente.";
    return memories.map((m) => `- ${m.summary}`).join("\n");
  }
}

// Registro sem sintaxe de decorator (como no i-agent): o bundle de produção é aceito pelo runtime.
const registerCallable = callable() as unknown as (fn: unknown, ctx: object) => void;
registerCallable(PatientAgent.prototype.resumo, {});
registerCallable(PatientAgent.prototype.memoria, {});
