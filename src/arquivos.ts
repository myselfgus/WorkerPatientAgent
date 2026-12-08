/**
 * Pasta arquivos/ do paciente — regra do Dr. Gustavo para todo o ecossistema.
 *
 *   patients/<slug>/arquivos/<tipo>/
 *     receitas   receitas (Memed etc.)
 *     exames     pedidos e resultados de exame
 *     atestados  atestado, encaminhamento, laudo, relatório
 *     recibos    recibos (Receita Saúde, pagamentos)
 *     outros     qualquer outro documento
 *     enviados   tudo o que o paciente manda (chat da página dele), sem classificar:
 *                enviados/AAAA-MM-DD/HHMMSS_<nome>
 *
 * As pastas de consulta (patients/<slug>/AAAA-MM-DD_n/) não entram aqui.
 * O PatientAgent (este worker) é o dono da gravação: dr-clientes, dr-doctor e wrp chamam
 * guardarArquivo/listarArquivos/moverArquivo/lerArquivo pelo WskRPC (service binding), sem LLM no meio.
 * Nada é sobrescrito nem apagado de vez: nome repetido ganha -2, -3…; mover manda o original para .trash/.
 */
import { PATIENTS_PREFIX, isPatientId } from "./context";

export const TIPOS_ARQUIVO = ["receitas", "exames", "atestados", "recibos", "outros", "enviados"] as const;
export type TipoArquivo = (typeof TIPOS_ARQUIVO)[number];

export const ROTULO_TIPO: Record<TipoArquivo, string> = {
  receitas: "Receitas",
  exames: "Exames",
  atestados: "Atestados",
  recibos: "Recibos",
  outros: "Outros",
  enviados: "Enviados",
};

const TZ = "America/Sao_Paulo";

export function ehTipoArquivo(t: unknown): t is TipoArquivo {
  return typeof t === "string" && (TIPOS_ARQUIVO as readonly string[]).includes(t);
}

export function prefixoArquivos(slug: string): string {
  if (!isPatientId(slug) || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error("slug de paciente inválido");
  return `${PATIENTS_PREFIX}${slug}/arquivos/`;
}

/** Nome seguro: sem acento, só [A-Za-z0-9._-], até 120 caracteres, mantendo a extensão. */
export function nomeSeguro(nome: string): string {
  const limpo = nome
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-.]+|-+$/g, "");
  if (!limpo) return "arquivo";
  if (limpo.length <= 120) return limpo;
  const m = /(\.[A-Za-z0-9]{1,8})$/.exec(limpo);
  const ext = m ? m[1] : "";
  return limpo.slice(0, 120 - ext.length).replace(/-+$/, "") + ext;
}

/** Tipo pelo nome do arquivo, quando quem grava não diz o tipo. */
export function tipoPeloNome(nome: string): TipoArquivo {
  const n = nome.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/recibo/.test(n)) return "recibos";
  if (/receita|prescri/.test(n)) return "receitas";
  if (/exame|pedido-de-exame|laboratori/.test(n)) return "exames";
  if (/atestado|encaminhamento|laudo|relatorio/.test(n)) return "atestados";
  return "outros";
}

export function contentTypePeloNome(nome: string): string {
  const ext = /\.([a-z0-9]{1,8})$/i.exec(nome)?.[1]?.toLowerCase() ?? "";
  const mapa: Record<string, string> = {
    pdf: "application/pdf",
    md: "text/markdown; charset=utf-8",
    txt: "text/plain; charset=utf-8",
    json: "application/json",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    heic: "image/heic",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    m4a: "audio/mp4",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    ogg: "audio/ogg",
    webm: "audio/webm",
  };
  return mapa[ext] ?? "application/octet-stream";
}

function diaEHora(agora: Date): { dia: string; hora: string } {
  const dia = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
  const hora = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })
    .format(agora)
    .replace(/:/g, "");
  return { dia, hora };
}

/** Chave base (sem sufixo -n) de um arquivo novo. */
export function chaveArquivo(slug: string, tipo: TipoArquivo, nome: string, agora = new Date()): string {
  const base = prefixoArquivos(slug);
  const seguro = nomeSeguro(nome);
  if (tipo === "enviados") {
    const { dia, hora } = diaEHora(agora);
    return `${base}enviados/${dia}/${hora}_${seguro}`;
  }
  return `${base}${tipo}/${seguro}`;
}

/** A mesma chave com -n antes da extensão. */
export function comSufixo(chave: string, n: number): string {
  if (n <= 1) return chave;
  const barra = chave.lastIndexOf("/");
  const ponto = chave.lastIndexOf(".");
  if (ponto > barra + 1) return `${chave.slice(0, ponto)}-${n}${chave.slice(ponto)}`;
  return `${chave}-${n}`;
}

export interface ArquivoGuardado {
  key: string;
  tipo: TipoArquivo;
  nome: string;
  bytes: number;
  contentType: string;
}

export interface PedidoGuardar {
  slug: string;
  tipo?: TipoArquivo | string;
  nome: string;
  conteudo: ArrayBuffer | ArrayBufferView | ReadableStream | string;
  contentType?: string;
  /** Quem mandou: "paciente", "medico", "doctoragent", "wrp", "carne-leao"… */
  origem: string;
  /** Tamanho em bytes; obrigatório quando o conteúdo é stream. */
  bytes?: number;
}

type Env = { BUCKET: R2Bucket };

/** Grava em patients/<slug>/arquivos/<tipo>/ sem sobrescrever e confere com head(). */
export async function guardarArquivo(env: Env, p: PedidoGuardar): Promise<ArquivoGuardado> {
  const tipo: TipoArquivo = p.tipo === undefined || p.tipo === "" ? tipoPeloNome(p.nome) : (p.tipo as TipoArquivo);
  if (!ehTipoArquivo(tipo)) throw new Error(`tipo inválido: ${String(p.tipo)} (use ${TIPOS_ARQUIVO.join(", ")})`);
  if (typeof p.nome !== "string" || !p.nome.trim()) throw new Error("nome do arquivo vazio");
  const origem = String(p.origem || "desconhecida").slice(0, 60);
  const contentType = p.contentType || contentTypePeloNome(p.nome);
  const agora = new Date();
  const base = chaveArquivo(p.slug, tipo, p.nome, agora);

  let corpo: ArrayBuffer | ArrayBufferView | ReadableStream | string = p.conteudo;
  let tamanho: number | undefined = p.bytes;
  if (typeof corpo === "string") tamanho = new TextEncoder().encode(corpo).byteLength;
  else if (corpo instanceof ArrayBuffer) tamanho = corpo.byteLength;
  else if (ArrayBuffer.isView(corpo)) tamanho = corpo.byteLength;
  else {
    if (!tamanho || tamanho <= 0) throw new Error("envie bytes (tamanho) junto com o stream");
    if (typeof FixedLengthStream !== "undefined") corpo = (corpo as ReadableStream).pipeThrough(new FixedLengthStream(tamanho));
  }

  // Escolhe um nome livre antes de gravar (stream só pode ser lido uma vez).
  let key: string | null = null;
  for (let n = 1; n <= 50 && !key; n++) {
    const c = comSufixo(base, n);
    if (!(await env.BUCKET.head(c))) key = c;
  }
  if (!key) throw new Error("já existem arquivos demais com esse nome");

  const put = await env.BUCKET.put(key, corpo as ReadableStream | ArrayBuffer | string, {
    httpMetadata: { contentType },
    customMetadata: { origem, tipo, nomeOriginal: p.nome.slice(0, 200), enviadoEm: agora.toISOString() },
    onlyIf: new Headers({ "If-None-Match": "*" }),
  });
  if (!put) throw new Error("outro arquivo foi gravado com o mesmo nome agora; tente de novo");
  const conferido = await env.BUCKET.head(key);
  if (!conferido) throw new Error(`o arquivo não ficou gravado em ${key}`);
  if (tamanho !== undefined && conferido.size !== tamanho) throw new Error(`gravado com ${conferido.size} bytes, esperado ${tamanho}`);
  return { key, tipo, nome: key.split("/").pop()!.replace(/^\d{6}_/, ""), bytes: conferido.size, contentType };
}

export interface ItemArquivo {
  key: string;
  tipo: TipoArquivo;
  nome: string;
  bytes: number;
  enviadoEm: string;
  origem: string | null;
  contentType: string | null;
}

/** Lista os arquivos do paciente (todas as subpastas), do mais novo para o mais antigo. */
export async function listarArquivos(env: Env, slug: string, tipo?: TipoArquivo | string): Promise<ItemArquivo[]> {
  if (tipo !== undefined && tipo !== "" && !ehTipoArquivo(tipo)) throw new Error(`tipo inválido: ${tipo}`);
  const base = prefixoArquivos(slug);
  const prefix = tipo ? `${base}${tipo}/` : base;
  const itens: ItemArquivo[] = [];
  let cursor: string | undefined;
  do {
    const r = await env.BUCKET.list({ prefix, cursor, limit: 1000, include: ["customMetadata", "httpMetadata"] });
    for (const o of r.objects) {
      if (o.key.endsWith("/")) continue;
      const t = o.key.slice(base.length).split("/")[0];
      if (!ehTipoArquivo(t)) continue;
      itens.push({
        key: o.key,
        tipo: t,
        nome: o.key.split("/").pop()!.replace(/^\d{6}_/, ""),
        bytes: o.size,
        enviadoEm: o.customMetadata?.enviadoEm || o.uploaded.toISOString(),
        origem: o.customMetadata?.origem ?? null,
        contentType: o.httpMetadata?.contentType ?? null,
      });
    }
    cursor = r.truncated ? r.cursor : undefined;
  } while (cursor);
  return itens.sort((a, b) => b.enviadoEm.localeCompare(a.enviadoEm));
}

function dentroDoPaciente(slug: string, key: string): boolean {
  const base = `${PATIENTS_PREFIX}${slug}/`;
  return typeof key === "string" && key.startsWith(base) && !key.includes("..") && !key.slice(base.length).startsWith(".");
}

/**
 * Move um arquivo da pasta do paciente para arquivos/<tipoDestino>/: copia e manda o original
 * para .trash/<data e hora>/<chave original> (mesma convenção do siblings.ts). Nunca apaga de vez.
 */
export async function moverArquivo(env: Env, slug: string, key: string, tipoDestino: TipoArquivo | string, origem = "patientagent"): Promise<ArquivoGuardado & { de: string; lixeira: string }> {
  if (!ehTipoArquivo(tipoDestino)) throw new Error(`tipo inválido: ${String(tipoDestino)}`);
  if (!dentroDoPaciente(slug, key)) throw new Error("chave fora da pasta do paciente");
  const obj = await env.BUCKET.get(key);
  if (!obj) throw new Error("arquivo não encontrado");
  const nome = obj.customMetadata?.nomeOriginal || key.split("/").pop()!.replace(/^\d{6}_/, "");
  const novo = await guardarArquivo(env, {
    slug,
    tipo: tipoDestino,
    nome,
    conteudo: await obj.arrayBuffer(),
    contentType: obj.httpMetadata?.contentType,
    origem: obj.customMetadata?.origem || origem,
  });
  const lixeira = `.trash/${new Date().toISOString().replace(/[:.]/g, "-")}/${key}`;
  const original = await env.BUCKET.get(key);
  if (original) {
    await env.BUCKET.put(lixeira, original.body, { httpMetadata: original.httpMetadata, customMetadata: original.customMetadata });
    if (await env.BUCKET.head(lixeira)) await env.BUCKET.delete(key);
  }
  return { ...novo, de: key, lixeira };
}

/** Lê um arquivo de patients/<slug>/arquivos/ (para anexar em e-mail, baixar etc.). */
export async function lerArquivo(env: Env, slug: string, key: string): Promise<{ body: ArrayBuffer; contentType: string; nome: string; bytes: number } | null> {
  if (!key.startsWith(prefixoArquivos(slug)) || key.includes("..")) throw new Error("chave fora de arquivos/ do paciente");
  const obj = await env.BUCKET.get(key);
  if (!obj) return null;
  const nome = key.split("/").pop()!.replace(/^\d{6}_/, "");
  return { body: await obj.arrayBuffer(), contentType: obj.httpMetadata?.contentType || contentTypePeloNome(nome), nome, bytes: obj.size };
}
