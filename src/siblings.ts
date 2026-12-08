/**
 * Ligações do PatientAgent com os outros workers que guardam dados do mesmo paciente.
 * A chave em todos é o slug: o nome da pasta patients/<slug>/ no wai-bucket.
 *
 *   wtm          → WTM (WtmRPC) + WTM_HTTP (rotas /api do wtm)   transcrições
 *   wsm          → WSM (WsmRPC)                                  documentação da consulta
 *   wls          → WLS (WlsRPC)                                  painel ASL · VDLP · GEM e Leitura do caso
 *   dr-clientes  → CLIENTES (ClientesRPC)                        cadastro
 *
 * Memórias (Agent Memory, um perfil por slug em cada namespace): a do WSK é a única em que o
 * PatientAgent escreve; as outras são só consultadas.
 *
 * Quem usa o WSK é o médico: as ferramentas aceitam áudio, fonte e transcrição de fora da pasta do
 * paciente. O wtm transcreve qualquer áudio do wai-bucket; o wsm só trabalha sobre arquivo que
 * está em patients/<slug>/<consulta>/ (é ali que gravam o resultado), então o que vem de fora entra
 * primeiro na pasta por trazer_arquivo (cópia; a origem fica onde está).
 *
 * Arquivos: o PatientAgent move dentro da pasta e manda para a lixeira (.trash/); não apaga em definitivo.
 */
import { tool } from "ai";
import { z } from "zod";

import { PATIENTS_PREFIX } from "./context";
import { MAX_READ, MEMORY_FILE } from "./patient-files";

// ---------- contratos (só os métodos usados aqui, conferidos no código de cada worker) ----------

interface WtmJob {
  id: string;
  patient_slug: string;
  consulta: string | null;
  audio_key: string;
  transcript_key: string | null;
  transcript?: string | null;
  transcript_chars: number | null;
  status: string;
  error: string | null;
  wsm_run_id?: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface WtmRpc {
  transcribe(audioKey: string, options?: { force?: boolean; wsm?: boolean }): Promise<{ created: boolean; job: WtmJob }>;
  get(jobId: string, withTranscript?: boolean): Promise<WtmJob | null>;
}

export interface WsmRpc {
  start(input: { patientId: string; sourceKey: string; request?: string; force?: boolean }): Promise<unknown>;
  status(input: { patientId: string; runId: string }): Promise<unknown>;
  result(input: { patientId: string; runId: string }): Promise<unknown>;
  listRuns(input: { patientId: string }): Promise<unknown>;
  consult(input: { patientId: string; message: string; runId?: string }): Promise<unknown>;
}

interface WlsRegistro {
  id: string;
  status: string;
  criada_em: string;
  concluida_em: string | null;
  modelo: string;
  leitura: unknown;
  erro: string | null;
}

interface WlsEstado {
  atual: WlsRegistro | null;
  pronta: WlsRegistro | null;
}

export interface WlsRpc {
  listarConsultas(slug: string): Promise<unknown>;
  lerConsulta(slug: string, consulta: string): Promise<unknown>;
  painelPaciente(slug: string): Promise<unknown>;
  leitura(slug: string): Promise<WlsEstado>;
  gerarLeitura(slug: string, forcar?: boolean): Promise<WlsEstado>;
  linkPainel(slug: string, consulta?: string): Promise<string>;
  perguntar(slug: string, pergunta: string, quem?: string): Promise<{ resposta: string; fonte: string; analise: string; modelo: string }>;
  memoria(slug: string): Promise<unknown>;
  sincronizarMemoria(slug: string): Promise<unknown>;
}

interface ClienteAchado {
  userId: string | null;
  slug: string;
  nome: string;
  email: string;
  whatsapp: string;
  cpf: string;
  meetingId: string | null;
}

/** Gravação de teleconsulta que o dr-clientes já extraiu e que espera a escolha da pasta no wtm. */
export interface GravacaoPendente {
  sessionId: string;
  desde: string;
  arquivo: string;
  pastaSugerida: string | null;
  candidatas: string[];
}

/** Cadastro completo do paciente no dr-clientes (ClientesRPC.get). */
export interface ClienteCadastro {
  user_id: string; cpf: string | null; slug: string; nome: string; email: string; whatsapp: string; nascimento: string | null;
  cep: string; logradouro: string; numero: string; complemento: string; bairro: string; cidade: string; uf: string; sexo: string | null;
}

export interface ClientesRpc {
  search(q: string): Promise<ClienteAchado[]>;
  porSlug(slug: string): Promise<{ userId: string; slug: string; nome: string } | null>;
  get(userId: string): Promise<ClienteCadastro | null>;
  pendencias(slug: string): Promise<GravacaoPendente[]>;
}

interface MemoryProfile {
  recall(query: string, options?: { responseLength?: "short" | "medium" | "long" }): Promise<{ answer?: string }>;
}

interface MemoryNamespace {
  getProfile(id: string): Promise<MemoryProfile>;
}

export function binding<T>(env: Env, name: string): T | null {
  const b = (env as unknown as Record<string, unknown>)[name];
  return b ? (b as T) : null;
}

const absent = (name: string) => ({ erro: `Binding ${name} não configurado.` });

function failure(where: string, err: unknown) {
  return { erro: `${where}: ${err instanceof Error ? err.message : String(err)}`.slice(0, 500) };
}

/** Devolve o valor como veio quando cabe; senão, o JSON cortado, com aviso. */
export function fit(value: unknown, max = MAX_READ): unknown {
  const text = JSON.stringify(value) ?? "null";
  return text.length <= max ? value : { cortado: true, de: text.length, json: text.slice(0, max) };
}

/** Slug como o wtm grava em patient_slug (lib/keys.ts → slugify). */
export function wtmSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

// ---------- memórias ----------

/** Namespace de Agent Memory de cada worker; o perfil tem o nome do slug em todos. */
export const MEMORIES: { binding: string; label: string }[] = [
  { binding: "MEMORY", label: "Memória do WSK" },
  { binding: "WTM_MEMORY", label: "Memória do WTM — transcrições (somente leitura)" },
  { binding: "WSM_MEMORY", label: "Memória do WSM — documentação (somente leitura)" },
  { binding: "WLS_MEMORY", label: "Memória do WLS — ASL, VDLP, GEM e Leitura do caso (somente leitura)" },
  { binding: "CLIENTES_MEMORY", label: "Memória do dr-clientes — cadastro e teleconsultas (somente leitura)" },
];

/** Consulta, em paralelo, a memória do paciente em cada worker. Uma que falhe não derruba as outras. */
export async function recallAll(env: Env, slug: string, query: string): Promise<string> {
  const answers = await Promise.allSettled(
    MEMORIES.map(async (m) => {
      const ns = binding<MemoryNamespace>(env, m.binding);
      if (!ns) return "";
      const { answer } = await (await ns.getProfile(slug)).recall(query, { responseLength: "medium" });
      return answer?.trim() ? `${m.label}:\n${answer.trim()}` : "";
    }),
  );
  const parts = answers.flatMap((a) => (a.status === "fulfilled" && a.value ? [a.value] : []));
  return parts.join("\n\n") || "Nenhuma memória relevante encontrada.";
}

// ---------- ferramentas ----------

const WTM_BASE = "https://wtm.internal";

async function wtmGet<T>(env: Env, path: string): Promise<T> {
  const http = binding<Fetcher>(env, "WTM_HTTP");
  if (!http) throw new Error("Binding WTM_HTTP não configurado.");
  const res = await http.fetch(`${WTM_BASE}${path}`);
  const body = await res.text();
  if (!res.ok) throw new Error(`wtm ${path.split("?")[0]}: ${res.status} ${body.slice(0, 200)}`);
  return JSON.parse(body) as T;
}

function jobView(j: WtmJob) {
  return {
    jobId: j.id,
    paciente: j.patient_slug,
    consulta: j.consulta,
    status: j.status,
    erro: j.error,
    audio: j.audio_key,
    transcricao: j.transcript_key,
    caracteres: j.transcript_chars,
    wsmRunId: j.wsm_run_id ?? null,
    criadoEm: j.created_at,
    concluidoEm: j.completed_at,
  };
}

const CONSULTA = /^\d{4}-\d{2}-\d{2}(_\d{1,2})?$/;
/** Extensões de áudio, como em src/conferencia.ts. */
const AUDIO = /\.(m4a|mp4|aac|mp3|mpeg|mpga|wav|ogg|oga|opus|webm|flac|aiff|aif)$/i;

/** Data de hoje em São Paulo (AAAA-MM-DD), como nas pastas de consulta. */
function hoje(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

/** Chave R2 sem barra inicial e sem segmentos vazios, "." ou "..". */
export function cleanKey(key: string): string | null {
  const k = key.trim().replace(/^\/+/, "");
  if (!k || k.length > 1000 || /[\\\u0000-\u001f\u007f]/.test(k)) return null;
  return k.split("/").some((p) => !p || p === "." || p === "..") ? null : k;
}

/**
 * O nome do cadastro pode ser mais curto ou mais longo que o nome da pasta (ex.: pasta com o nome
 * completo, cadastro só com nome e sobrenome). Parecidos: mesmo primeiro nome e todas as palavras do
 * mais curto aparecem, na ordem, no mais longo.
 */
export function sameName(a: string, b: string): boolean {
  const wa = a.split("-").filter(Boolean);
  const wb = b.split("-").filter(Boolean);
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa];
  if (short.length < 2 || short[0] !== long[0]) return false;
  let at = 0;
  for (const w of short) {
    at = long.indexOf(w, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

export function siblingTools(env: Env, slug: string) {
  const base = `${PATIENTS_PREFIX}${slug}/`;
  const cadastroView = (c: ClienteAchado) => ({
    userId: c.userId,
    nome: c.nome,
    email: c.email,
    whatsapp: c.whatsapp,
    fichaPreenchida: !!c.cpf,
    salaDeTeleconsulta: !!c.meetingId,
  });

  return {
    transcricao: tool({
      description:
        "WTM (transcrição de áudios): lista as transcrições deste paciente, vê o status de uma, lê o texto ou manda transcrever um áudio. O áudio e a transcrição podem ser de fora da pasta do paciente; o resultado diz de que pasta são.",
      inputSchema: z.object({
        acao: z.enum(["listar", "status", "texto", "transcrever"]),
        jobId: z.string().optional().describe("ID da transcrição (tx-...)"),
        audioKey: z.string().optional().describe("Chave R2 do áudio p/ transcrever (qualquer áudio do wai-bucket), ex.: patients/<slug>/<consulta>/<arquivo>.m4a"),
        refazer: z.boolean().optional().describe("Transcreve de novo mesmo se já houver transcrição desse áudio"),
      }),
      execute: async ({ acao, jobId, audioKey, refazer }) => {
        try {
          const mine = wtmSlug(slug);
          if (acao === "listar") {
            const r = await wtmGet<{ transcriptions: WtmJob[] }>(env, `/api/transcriptions?patient=${encodeURIComponent(slug)}&limit=100`);
            return r.transcriptions.filter((j) => j.patient_slug === mine).map(jobView);
          }
          const wtm = binding<WtmRpc>(env, "WTM");
          if (!wtm) return absent("WTM");
          if (acao === "transcrever") {
            const key = audioKey ? cleanKey(audioKey) : null;
            if (!key) return { erro: "Informe audioKey (chave do áudio no wai-bucket)." };
            const r = await wtm.transcribe(key, { force: refazer === true });
            return { novo: r.created, ...jobView(r.job), deOutraPasta: r.job.patient_slug !== mine };
          }
          if (!jobId) return { erro: "Informe jobId." };
          const job = await wtm.get(jobId, acao === "texto");
          if (!job) return { erro: "Transcrição não encontrada." };
          const view = { ...jobView(job), deOutraPasta: job.patient_slug !== mine };
          if (acao === "status") return view;
          if (!job.transcript) return { erro: `Transcrição ainda não está pronta (status: ${job.status}).` };
          return { ...view, texto: fit(job.transcript) };
        } catch (err) {
          return failure("WTM", err);
        }
      },
    }),

    documentacao: tool({
      description:
        "WSM (documentação da consulta deste paciente: nota e documentos derivados): lista as execuções, inicia uma a partir da transcrição da consulta, vê status, lê o resultado ou faz uma pergunta ao ScribeAgent do paciente.",
      inputSchema: z.object({
        acao: z.enum(["listar", "iniciar", "status", "resultado", "consultar"]),
        sourceKey: z.string().optional().describe("Chave R2 da fonte p/ iniciar: patients/<slug>/<consulta>/<arquivo>. Se for um áudio, uso a transcrição da consulta (<consulta>/wtm/transcricao.txt). Fonte de fora da pasta: traga antes com trazer_arquivo."),
        runId: z.string().optional().describe("ID da execução (wsm_...)"),
        pergunta: z.string().optional(),
        refazer: z.boolean().optional(),
      }),
      execute: async ({ acao, sourceKey, runId, pergunta, refazer }) => {
        const wsm = binding<WsmRpc>(env, "WSM");
        if (!wsm) return absent("WSM");
        try {
          if (acao === "listar") return await wsm.listRuns({ patientId: slug });
          if (acao === "iniciar") {
            const key = sourceKey ? cleanKey(sourceKey) : null;
            if (!key) return { erro: "Informe sourceKey." };
            if (!key.startsWith(base)) return { erro: "O WSM grava o resultado ao lado da fonte, na pasta da consulta. Esta fonte está fora da pasta do paciente: traga-a com trazer_arquivo e inicie pela chave devolvida.", fonte: key };
            let fonte = key;
            if (AUDIO.test(key)) {
              const consulta = key.slice(base.length).split("/")[0] ?? "";
              fonte = `${base}${consulta}/wtm/transcricao.txt`;
              const bucket = binding<R2Bucket>(env, "BUCKET");
              const pronta = bucket ? await bucket.head(fonte).catch(() => null) : null;
              if (!pronta)
                return {
                  erro: `A transcrição desta consulta ainda não existe (${fonte}). O WSM trabalha só com a transcrição: mande o áudio ao WTM com a ferramenta transcricao — quando a transcrição fica pronta, o WTM dispara o WSM.`,
                  fonte: key,
                };
            }
            return await wsm.start({ patientId: slug, sourceKey: fonte, ...(refazer ? { force: true } : {}) });
          }
          if (acao === "consultar") {
            if (!pergunta) return { erro: "Informe pergunta." };
            return await wsm.consult({ patientId: slug, message: pergunta, ...(runId ? { runId } : {}) });
          }
          if (!runId) return { erro: "Informe runId." };
          if (acao === "status") return await wsm.status({ patientId: slug, runId });
          return fit(await wsm.result({ patientId: slug, runId }));
        } catch (err) {
          return failure("WSM", err);
        }
      },
    }),

    trazer_arquivo: tool({
      description:
        "Copia para a pasta deste paciente um arquivo que está em outro lugar do wai-bucket (outra pasta, envio avulso), dentro de uma consulta. A origem não é apagada. Use quando o Dr. Gustavo indicar um áudio, transcrição ou documento de fora da pasta; depois use a chave devolvida em documentacao ou transcricao.",
      inputSchema: z.object({
        origem: z.string().describe("Chave R2 do arquivo no wai-bucket"),
        consulta: z.string().optional().describe("Pasta da consulta de destino (AAAA-MM-DD ou AAAA-MM-DD_N). Sem informar: hoje."),
        nome: z.string().optional().describe("Nome do arquivo no destino. Sem informar: o mesmo da origem."),
      }),
      execute: async ({ origem, consulta, nome }) => {
        try {
          const from = cleanKey(origem);
          if (!from) return { erro: "Chave de origem inválida." };
          const pasta = consulta?.trim() || hoje();
          if (!CONSULTA.test(pasta)) return { erro: "Consulta inválida: use AAAA-MM-DD ou AAAA-MM-DD_N." };
          const file = (nome?.trim() || from.split("/").pop() || "").replace(/[\\/\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 180);
          if (!file || file.startsWith(".")) return { erro: "Nome de arquivo inválido." };
          const to = `${base}${pasta}/${file}`;
          if (to === from) return { chave: to, copiado: false, aviso: "O arquivo já está nessa pasta." };
          const bucket = env.BUCKET;
          if (await bucket.head(to)) return { erro: "Já existe um arquivo com esse nome nessa consulta. Informe outro nome.", chave: to };
          const src = await bucket.get(from);
          if (!src) return { erro: "Arquivo de origem não encontrado no wai-bucket.", origem: from };
          await bucket.put(to, src.body, {
            httpMetadata: src.httpMetadata,
            customMetadata: { ...(src.customMetadata ?? {}), origem: from.slice(0, 900), trazidoPor: "wsk" },
          });
          return { chave: to, copiado: true, bytes: src.size, origem: from };
        } catch (err) {
          return failure("wai-bucket", err);
        }
      },
    }),

    mover_arquivo: tool({
      description:
        "Move ou renomeia um arquivo dentro da pasta deste paciente (de um caminho relativo para outro). Não sobrescreve arquivo existente.",
      inputSchema: z.object({
        de: z.string().describe("Caminho relativo atual, ex.: 2026-05-04/gravacao.m4a"),
        para: z.string().describe("Caminho relativo novo, ex.: 2026-05-05/gravacao.m4a"),
      }),
      execute: async ({ de, para }) => {
        try {
          const from = cleanKey(de);
          const to = cleanKey(para);
          if (!from || !to) return { erro: "Caminho inválido: use caminhos relativos à pasta do paciente." };
          if (from === to) return { erro: "Origem e destino são o mesmo arquivo." };
          if (from === MEMORY_FILE || to === MEMORY_FILE) return { erro: "O MEMORY.md do paciente não é movido por aqui." };
          const bucket = env.BUCKET;
          if (await bucket.head(base + to)) return { erro: "Já existe um arquivo no destino.", destino: to };
          const src = await bucket.get(base + from);
          if (!src) return { erro: "Arquivo não encontrado na pasta do paciente.", origem: from };
          await bucket.put(base + to, src.body, { httpMetadata: src.httpMetadata, customMetadata: src.customMetadata });
          if (!(await bucket.head(base + to))) return { erro: "A cópia para o destino não foi confirmada; a origem ficou onde estava." };
          await bucket.delete(base + from);
          return { movido: true, de: from, para: to, bytes: src.size };
        } catch (err) {
          return failure("wai-bucket", err);
        }
      },
    }),

    mover_para_lixo: tool({
      description:
        "Manda um arquivo da pasta deste paciente para a lixeira do wai-bucket (.trash/), de onde pode ser recuperado. Não apaga em definitivo. Use só quando o Dr. Gustavo pedir.",
      inputSchema: z.object({ caminho: z.string().describe("Caminho relativo do arquivo na pasta do paciente") }),
      execute: async ({ caminho }) => {
        try {
          const rel = cleanKey(caminho);
          if (!rel) return { erro: "Caminho inválido: use o caminho relativo à pasta do paciente." };
          if (rel === MEMORY_FILE) return { erro: "O MEMORY.md do paciente não vai para a lixeira por aqui." };
          const bucket = env.BUCKET;
          const key = base + rel;
          const src = await bucket.get(key);
          if (!src) return { erro: "Arquivo não encontrado na pasta do paciente.", caminho: rel };
          // Mesma convenção da lixeira do wai-bucket: .trash/<data e hora>/<chave original>.
          const lixo = `.trash/${new Date().toISOString().replace(/[:.]/g, "-")}/${key}`;
          await bucket.put(lixo, src.body, {
            httpMetadata: src.httpMetadata,
            customMetadata: { ...(src.customMetadata ?? {}), origem: key.slice(0, 900), enviadoAoLixoPor: "wsk" },
          });
          if (!(await bucket.head(lixo))) return { erro: "A cópia para a lixeira não foi confirmada; o arquivo ficou onde estava." };
          await bucket.delete(key);
          return { naLixeira: true, caminho: rel, lixeira: lixo, bytes: src.size };
        } catch (err) {
          return failure("wai-bucket", err);
        }
      },
    }),

    painel_linguistico: tool({
      description:
        "WLS (painel ASL · VDLP · GEM deste paciente): perguntar ao agente de linguagem do paciente (acao perguntar, com pergunta: responde com a memória das análises e, quando preciso, com os arquivos e a Leitura do caso), consultas que têm os três arquivos, linhas do painel, os JSON de uma consulta, a Leitura do caso (ler ou gerar), o link do painel, e a memória do WLS (memoria: arquivos já gravados; atualizar_memoria: grava o que for novo).",
      inputSchema: z.object({
        acao: z.enum(["perguntar", "consultas", "painel", "consulta", "leitura", "gerar_leitura", "link", "memoria", "atualizar_memoria"]),
        pergunta: z.string().optional().describe("Em perguntar: a pergunta sobre as análises de linguagem deste paciente"),
        consulta: z.string().optional().describe("Pasta da consulta, ex.: 2026-05-04_1"),
        refazer: z.boolean().optional().describe("Em gerar_leitura: gera de novo mesmo sem mudança nos arquivos"),
      }),
      execute: async ({ acao, consulta, refazer, pergunta }) => {
        const wls = binding<WlsRpc>(env, "WLS");
        if (!wls) return absent("WLS");
        try {
          if (acao === "perguntar") {
            if (!pergunta?.trim()) return { erro: "Informe pergunta." };
            return fit(await wls.perguntar(slug, pergunta.slice(0, 4000), "PatientAgent"));
          }
          if (acao === "memoria") return fit(await wls.memoria(slug));
          if (acao === "atualizar_memoria") return await wls.sincronizarMemoria(slug);
          if (acao === "consultas") return await wls.listarConsultas(slug);
          if (acao === "painel") return fit(await wls.painelPaciente(slug));
          if (acao === "link") return { link: await wls.linkPainel(slug, consulta) };
          if (acao === "consulta") {
            if (!consulta) return { erro: "Informe consulta." };
            return fit(await wls.lerConsulta(slug, consulta));
          }
          const estado = acao === "gerar_leitura" ? await wls.gerarLeitura(slug, refazer === true) : await wls.leitura(slug);
          const resumo = (r: WlsRegistro | null) => (r ? { id: r.id, status: r.status, criada: r.criada_em, concluida: r.concluida_em, modelo: r.modelo, erro: r.erro } : null);
          return fit({ atual: resumo(estado.atual), pronta: resumo(estado.pronta), leitura: estado.pronta?.leitura ?? null });
        } catch (err) {
          return failure("WLS", err);
        }
      },
    }),

    gravacoes_teleconsulta: tool({
      description:
        "dr-clientes (teleconsulta): gravações deste paciente que já tiveram o áudio extraído e ainda esperam a escolha da pasta no WTM. Quem extrai o áudio da gravação e envia ao WTM é o dr-clientes; aqui você só vê o que está parado.",
      inputSchema: z.object({}),
      execute: async () => {
        const clientes = binding<ClientesRpc>(env, "CLIENTES");
        if (!clientes) return absent("CLIENTES");
        try {
          const paradas = await clientes.pendencias(slug);
          return paradas.length ? { paradas } : { paradas: [], aviso: "Nenhuma gravação de teleconsulta esperando escolha de pasta." };
        } catch (err) {
          return failure("dr-clientes", err);
        }
      },
    }),

    cadastro: tool({
      description:
        "dr-clientes (cadastro deste paciente): nome completo, e-mail, WhatsApp, identificador do cadastro e se há ficha preenchida e sala de teleconsulta. Não devolve o número do CPF. Quando o nome do cadastro difere do nome da pasta, devolve os cadastros de nome parecido para o Dr. Gustavo confirmar.",
      inputSchema: z.object({}),
      execute: async () => {
        const clientes = binding<ClientesRpc>(env, "CLIENTES");
        if (!clientes) return absent("CLIENTES");
        try {
          const hit = (await clientes.search(slug)).find((c) => c.slug === slug && c.userId);
          if (hit) return { cadastrado: true, ...cadastroView(hit) };
          // Cadastro feito com o nome mais curto ou mais longo que o da pasta.
          const words = slug.split("-").filter(Boolean);
          const q = words.length > 1 ? `${words[0]} ${words[words.length - 1]}` : slug;
          const wide = words.length > 1 ? [...(await clientes.search(q)), ...(await clientes.search(words.slice(0, 2).join(" ")))] : [];
          const seen = new Set<string>();
          const parecidos = wide.filter((c) => c.userId && sameName(c.slug, slug) && !seen.has(c.slug) && seen.add(c.slug));
          if (!parecidos.length) return { cadastrado: false, aviso: "Este paciente não tem cadastro no dr-clientes." };
          return {
            cadastrado: false,
            aviso: "Não há cadastro com o mesmo nome da pasta. Há cadastro de nome parecido: confirme com o Dr. Gustavo se é a mesma pessoa antes de usar.",
            parecidos: parecidos.map((c) => ({ nomeNoCadastro: c.slug, ...cadastroView(c) })),
          };
        } catch (err) {
          return failure("dr-clientes", err);
        }
      },
    }),
  };
}
