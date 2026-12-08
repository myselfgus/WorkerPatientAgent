import { readPage, renderPdf } from "./browser";
import { isPatientId } from "./context";
import { contentTypeFor, documentKey, isReadableUrl, parseFilePath } from "./files-api";
import { ehTipoArquivo, tipoPeloNome } from "./arquivos";
import { PatientFiles } from "./patient-files";

const MAX_BYTES = 25 * 1024 * 1024;
const FORMATS = ["md", "pdf", "docx", "pptx"] as const;
const MAX_BODY = 35 * 1024 * 1024; // JSON com base64 de 25 MB
const MAX_WEB_BODY = 16 * 1024; // { url }
const MAX_HTML_BODY = 5 * 1024 * 1024; // { html, titulo } do editor
type Format = (typeof FORMATS)[number];

const ROUTE = /^\/api\/patients\/([^/]+)\/(files|documentos|anexos)(?:\/(.*))?$/;
const MAX_ANEXO = 500 * 1024 * 1024;
const AUDIO_EXT = /\.(m4a|mp4|aac|mp3|mpeg|mpga|wav|ogg|oga|opus|webm|flac|aiff|aif)$/i;
const NO_STORE = { "cache-control": "no-store" };

function fail(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: NO_STORE });
}

const isJson = (request: Request) => (request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json");

/** Decodifica base64 estrito direto num Uint8Array do tamanho exato; "grande" se passar de MAX_BYTES. */
function decodeBase64(text: string): Uint8Array | "grande" | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null;
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const size = (text.length / 4) * 3 - pad;
  if (size > MAX_BYTES) return "grande";
  const out = new Uint8Array(size);
  let at = 0;
  try {
    for (let i = 0; i < text.length; i += 65536) {
      const bin = atob(text.slice(i, i + 65536));
      for (let j = 0; j < bin.length; j++) out[at++] = bin.charCodeAt(j);
    }
  } catch {
    return null;
  }
  return out;
}

/** Lê o corpo por stream contando bytes; null se passar de `max`. */
async function readLimited(request: Request, max = MAX_BODY): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

async function readFile(files: PatientFiles, rawRel: string): Promise<Response> {
  const rel = parseFilePath(files.id, rawRel);
  if (!rel) return fail("Caminho inválido.", 400);
  // Sem teto de tamanho: o corpo vem em stream do R2 (o limite de 25 MB fica no visualizador do cliente).
  const obj = await files.readBinary(rel);
  if (!obj) return fail("Arquivo não encontrado.", 404);
  return new Response(obj.body, { headers: { "content-length": String(obj.size), ...NO_STORE, "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "content-type": contentTypeFor(rel) ?? "application/octet-stream" } });
}

async function saveDocument(files: PatientFiles, request: Request): Promise<Response> {
  if (!isJson(request)) return fail("Envie application/json.", 415);
  const raw = await readLimited(request);
  if (!raw) return fail("Documento grande demais.", 413);
  let body: { nome?: unknown; formato?: unknown; conteudo?: unknown; tipo?: unknown } | null;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object" || typeof body.nome !== "string" || !body.nome.trim() || typeof body.conteudo !== "string") return fail("Corpo inválido.", 400);
  if (typeof body.formato !== "string" || !(FORMATS as readonly string[]).includes(body.formato)) return fail("Formato inválido.", 400);
  const formato = body.formato as Format;
  // Tipo da pasta arquivos/<tipo>/: o que vier no corpo, senão pelo nome (src/arquivos.ts).
  const tipo = body.tipo === undefined || body.tipo === "" ? tipoPeloNome(body.nome) : body.tipo;
  if (!ehTipoArquivo(tipo) || tipo === "enviados") return fail("Tipo inválido.", 400);
  let content: ArrayBuffer | string;
  if (formato === "md") {
    if (new TextEncoder().encode(body.conteudo).byteLength > MAX_BYTES) return fail("Documento grande demais.", 413);
    content = body.conteudo;
  } else {
    const bytes = decodeBase64(body.conteudo);
    if (bytes === "grande") return fail("Documento grande demais.", 413);
    if (!bytes) return fail("Conteúdo base64 inválido.", 400);
    content = bytes.buffer as ArrayBuffer;
  }
  if (!(await files.exists())) return fail("Paciente não encontrado.", 404);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  for (let n = 1; n <= 9; n++) {
    const key = documentKey(files.id, body.nome, date, formato, n === 1 ? undefined : n, tipo);
    if (await files.writeDocument(key, content, contentTypeFor(`x.${formato}`) ?? "application/octet-stream")) {
      return Response.json({ caminho: key.slice(files.base.length) }, { status: 201, headers: NO_STORE });
    }
  }
  return fail("Já existem versões demais com esse nome.", 409);
}

/** Nome de arquivo seguro para a pasta: sem barras nem controle, com extensão, sem ponto inicial. */
export function attachmentName(raw: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  name = name.replace(/[\\/\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(-150).trim();
  return name && !name.startsWith(".") && /\.[A-Za-z0-9]{1,8}$/.test(name) ? name : null;
}

/**
 * Anexo enviado do aparelho pela conversa. Áudio entra na pasta da consulta do dia
 * (patients/<id>/<AAAA-MM-DD…>/), onde o WTM e o WSM trabalham; os outros arquivos, em arquivos/<tipo>/
 * (tipo pelo nome; sem tipo reconhecido, arquivos/outros/ — ver src/arquivos.ts).
 * Não sobrescreve: se o nome já existe, acrescenta -2, -3…
 */
async function saveAttachment(files: PatientFiles, rawName: string, request: Request): Promise<Response> {
  const name = attachmentName(rawName);
  if (!name) return fail("Nome de arquivo inválido.", 400);
  const size = Number(request.headers.get("content-length") ?? "");
  if (!request.body || !Number.isFinite(size) || size <= 0) return fail("Envie o arquivo no corpo, com content-length.", 411);
  if (size > MAX_ANEXO) return fail("Arquivo grande demais (limite de 500 MB).", 413);
  if (!(await files.exists())) return fail("Paciente não encontrado.", 404);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const audio = AUDIO_EXT.test(name);
  const dir = audio ? `${await files.consultaDoDia(date)}/` : `arquivos/${tipoPeloNome(name)}/`;
  const dot = name.lastIndexOf(".");
  const stem = audio ? name.slice(0, dot) : `${date}-${name.slice(0, dot)}`;
  const ext = name.slice(dot);
  const contentType = request.headers.get("content-type") || contentTypeFor(name) || "application/octet-stream";
  // Escolhe um nome livre antes de gravar: o corpo é um stream e só pode ser lido uma vez.
  let rel: string | null = null;
  for (let n = 1; n <= 9 && !rel; n++) {
    const candidate = `${dir}${stem}${n === 1 ? "" : `-${n}`}${ext}`;
    if (!(await files.hasFile(candidate))) rel = candidate;
  }
  if (!rel) return fail("Já existem arquivos demais com esse nome.", 409);
  // O R2 só aceita stream de tamanho conhecido.
  const body = typeof FixedLengthStream === "undefined" ? request.body : request.body.pipeThrough(new FixedLengthStream(size));
  if (await files.writeAttachment(rel, body, contentType, name)) {
    return Response.json({ caminho: rel, chave: files.base + rel, bytes: size, audio }, { status: 201, headers: NO_STORE });
  }
  return fail("Já existem arquivos demais com esse nome.", 409);
}

/** Corpo JSON (objeto) limitado a `max` bytes; "grande" se passar, null se inválido. */
async function readJson(request: Request, max: number): Promise<Record<string, unknown> | "grande" | null> {
  const raw = await readLimited(request, max);
  if (!raw) return "grande";
  try {
    const body: unknown = JSON.parse(new TextDecoder().decode(raw));
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Falha do Browser Rendering: URL recusada no caminho (400), tempo esgotado (504) ou outra (502). */
function browserFail(where: string, err: unknown): Response {
  const name = err instanceof Error ? err.name : "unknown";
  if (name === "UrlRecusada") return fail("URL recusada.", 400);
  if (name === "TimeoutError") return fail("A página demorou demais para responder.", 504);
  console.error(where, name);
  return fail("O navegador não conseguiu concluir.", 502);
}

async function webRead(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, MAX_WEB_BODY);
  if (body === "grande") return fail("Corpo grande demais.", 413);
  const url = body && typeof body.url === "string" ? isReadableUrl(body.url.trim()) : null;
  if (!url) return fail("URL recusada.", 400);
  try {
    const page = await readPage(env, url);
    return Response.json({ url: url.href, ...page }, { headers: NO_STORE });
  } catch (err) {
    return browserFail("web_read_failed", err);
  }
}

async function pdfFromHtml(request: Request, env: Env): Promise<Response> {
  const body = await readJson(request, MAX_HTML_BODY);
  if (body === "grande") return fail("Documento grande demais.", 413);
  if (!body || typeof body.html !== "string" || !body.html.trim()) return fail("Corpo inválido.", 400);
  const titulo = typeof body.titulo === "string" && body.titulo.trim() ? body.titulo.trim().slice(0, 200) : "Documento";
  try {
    const pdf = await renderPdf(env, body.html, titulo);
    return new Response(pdf, { headers: { ...NO_STORE, "content-type": "application/pdf" } });
  } catch (err) {
    return browserFail("render_pdf_failed", err);
  }
}

/** Rotas de arquivo/documento do paciente e do navegador; null quando o pedido não é desta camada. */
export async function handleApi(request: Request, env: Env, pathname: string): Promise<Response | null> {
  if (request.method === "POST" && (pathname === "/api/web/read" || pathname === "/api/render/pdf")) {
    if (!isJson(request)) return fail("Envie application/json.", 415);
    return pathname === "/api/web/read" ? webRead(request, env) : pdfFromHtml(request, env);
  }
  const m = ROUTE.exec(pathname);
  if (!m) return null;
  const [, id, kind, rest] = m;
  if (!isPatientId(id)) return fail("Paciente não encontrado.", 404);
  const files = new PatientFiles(env.BUCKET, id);
  if (kind === "files" && request.method === "GET") {
    if (rest !== undefined) return readFile(files, rest);
    if (!(await files.exists())) return fail("Paciente não encontrado.", 404);
    const list = (await files.keys()).flatMap((k) => {
      const caminho = k.key.slice(files.base.length);
      const tipo = contentTypeFor(caminho);
      return tipo ? [{ caminho, bytes: k.size, tipo }] : [];
    });
    return Response.json(list, { headers: NO_STORE });
  }
  if (kind === "documentos" && rest === undefined && request.method === "POST") return saveDocument(files, request);
  if (kind === "anexos" && rest !== undefined && request.method === "PUT") return saveAttachment(files, rest, request);
  return null;
}
