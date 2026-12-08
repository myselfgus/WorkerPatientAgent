import { PATIENTS_PREFIX, patientLabel, selectContextKeys } from "./context";

const TEXT_EXT = /\.(md|txt|json)$/i;
const SESSION_DIR = /^\d{4}-\d{2}-\d{2}/;
export const MAX_READ = 150_000;
export const MEMORY_FILE = ".agents/MEMORY.md";
export const WSK_SECTION = "## Registro do WSK";

export function clip(text: string, max = MAX_READ): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n\n[… cortado em ${max} caracteres de ${text.length}]`;
}

export function fold(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

/** Caminho relativo seguro dentro da pasta do paciente, só arquivos de texto. */
export function safeRelative(rel: string): string | null {
  const clean = rel.trim().replace(/^\/+/, "");
  if (!clean || clean.includes("\\") || /[\u0000-\u001f]/.test(clean)) return null;
  if (clean.split("/").some((s) => s === "" || s === "." || s === "..")) return null;
  return TEXT_EXT.test(clean) ? clean : null;
}

/** Insere uma linha no fim da seção do WSK (cria a seção se não existir), sem tocar no resto do arquivo. */
export function appendToSection(doc: string, line: string, title: string): string {
  const base = doc.replace(/\s+$/, "");
  const at = base.indexOf(WSK_SECTION);
  if (at < 0) return `${base ? `${base}\n\n` : `# Memória — ${title}\n\n`}${WSK_SECTION}\n\n${line}\n`;
  const next = base.indexOf("\n## ", at + WSK_SECTION.length);
  if (next < 0) return `${base}\n${line}\n`;
  return `${base.slice(0, next).replace(/\s+$/, "")}\n${line}\n${base.slice(next)}\n`;
}

/** Só a seção escrita pelo WSK (o resto do MEMORY.md não é do WSK). */
export function wskSection(doc: string): string {
  const at = doc.indexOf(WSK_SECTION);
  if (at < 0) return "";
  const next = doc.indexOf("\n## ", at + WSK_SECTION.length);
  return doc.slice(at, next < 0 ? undefined : next).trim();
}

export interface SessionInfo {
  sessao: string;
  transcript: string | null;
  arquivos: number;
}

export class PatientFiles {
  constructor(
    private readonly bucket: R2Bucket,
    readonly id: string,
  ) {}

  get base(): string {
    return `${PATIENTS_PREFIX}${this.id}/`;
  }

  get label(): string {
    return patientLabel(this.id);
  }

  async exists(): Promise<boolean> {
    return (await this.bucket.list({ prefix: this.base, limit: 1 })).objects.length > 0;
  }

  async keys(): Promise<{ key: string; size: number; uploaded: Date }[]> {
    const out: { key: string; size: number; uploaded: Date }[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: this.base, cursor, limit: 1000 });
      out.push(...page.objects.map((o) => ({ key: o.key, size: o.size, uploaded: o.uploaded })));
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return out;
  }

  async read(rel: string): Promise<string | null> {
    const safe = safeRelative(rel);
    if (!safe) return null;
    const obj = await this.bucket.get(this.base + safe);
    return obj ? obj.text() : null;
  }

  /** Objeto bruto (qualquer tipo) por caminho relativo já validado por `parseFilePath`. */
  async readBinary(rel: string): Promise<R2ObjectBody | null> {
    return this.bucket.get(this.base + rel);
  }

  /** Grava um documento sem sobrescrever; false se a chave já existe. */
  async writeDocument(key: string, body: ArrayBuffer | string, contentType: string): Promise<boolean> {
    if (!key.startsWith(`${this.base}arquivos/`)) throw new Error("chave fora de arquivos/");
    const tipo = key.slice(`${this.base}arquivos/`.length).split("/")[0];
    const put = await this.bucket.put(key, body, {
      httpMetadata: { contentType },
      customMetadata: { origem: "medico", tipo, nomeOriginal: key.split("/").pop()!.slice(0, 200), enviadoEm: new Date().toISOString() },
      onlyIf: new Headers({ "If-None-Match": "*" }),
    });
    return put !== null;
  }

  /** Pasta da consulta de um dia: a que já existe com essa data (ex.: 2026-05-04_1), senão a própria data. */
  async consultaDoDia(date: string): Promise<string> {
    const page = await this.bucket.list({ prefix: `${this.base}${date}`, delimiter: "/", limit: 50 });
    const dirs = page.delimitedPrefixes.map((p) => p.slice(this.base.length).replace(/\/$/, "")).sort();
    return dirs[0] ?? date;
  }

  async hasFile(rel: string): Promise<boolean> {
    return (await this.bucket.head(this.base + rel)) !== null;
  }

  /** Grava um anexo enviado pela conversa, sem sobrescrever; false se a chave já existe. */
  async writeAttachment(rel: string, body: ReadableStream | ArrayBuffer, contentType: string, originalName: string): Promise<boolean> {
    const put = await this.bucket.put(this.base + rel, body, {
      httpMetadata: { contentType },
      customMetadata: { origem: "medico", tipo: rel.startsWith("arquivos/") ? rel.split("/")[1] : "", nomeOriginal: originalName.slice(0, 200), originalName: originalName.slice(0, 200), enviadoEm: new Date().toISOString() },
      onlyIf: new Headers({ "If-None-Match": "*" }),
    });
    return put !== null;
  }

  async sessions(): Promise<SessionInfo[]> {
    const keys = (await this.keys()).map((k) => k.key);
    const chosen = selectContextKeys(this.id, keys).keys;
    const byDir = new Map<string, number>();
    for (const key of keys) {
      const dir = key.slice(this.base.length).split("/")[0];
      if (SESSION_DIR.test(dir) && TEXT_EXT.test(key)) byDir.set(dir, (byDir.get(dir) ?? 0) + 1);
    }
    return [...byDir.keys()].sort().map((sessao) => {
      const hit = chosen.find((k) => k.startsWith(`${this.base}${sessao}/`));
      return { sessao, transcript: hit ? hit.slice(this.base.length) : null, arquivos: byDir.get(sessao) ?? 0 };
    });
  }

  async textFiles(): Promise<{ caminho: string; bytes: number }[]> {
    return (await this.keys())
      .filter((k) => TEXT_EXT.test(k.key))
      .map((k) => ({ caminho: k.key.slice(this.base.length), bytes: k.size }));
  }

  /** Busca simples (sem acento, sem caixa) na memória, documentos e um transcript por sessão. */
  async search(term: string, limit = 30): Promise<{ arquivo: string; trecho: string }[]> {
    const needle = fold(term.trim());
    if (!needle) return [];
    const keys = selectContextKeys(this.id, (await this.keys()).map((k) => k.key)).keys;
    const hits: { arquivo: string; trecho: string }[] = [];
    for (const key of keys) {
      const text = await (await this.bucket.get(key))?.text();
      if (!text) continue;
      const hay = fold(text);
      let from = 0;
      while (hits.length < limit) {
        const at = hay.indexOf(needle, from);
        if (at < 0) break;
        hits.push({ arquivo: key.slice(this.base.length), trecho: text.slice(Math.max(0, at - 240), at + needle.length + 240).replace(/\s+/g, " ") });
        from = at + needle.length;
      }
      if (hits.length >= limit) break;
    }
    return hits;
  }

  async memoryDoc(): Promise<string> {
    return (await (await this.bucket.get(this.base + MEMORY_FILE))?.text()) ?? "";
  }

  /** Acrescenta uma nota datada ao MEMORY.md com escrita condicional (não sobrescreve escrita concorrente). */
  async appendMemory(note: string, date: string): Promise<void> {
    const key = this.base + MEMORY_FILE;
    const line = `- ${date} — ${note.replace(/\s+/g, " ").trim()}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await this.bucket.get(key);
      const doc = current ? await current.text() : "";
      const next = appendToSection(doc, line, this.label);
      const put = await this.bucket.put(key, next, {
        httpMetadata: { contentType: "text/markdown; charset=utf-8" },
        customMetadata: current?.customMetadata,
        ...(current ? { onlyIf: { etagMatches: current.etag } } : {}),
      });
      if (put) return;
    }
    throw new Error("MEMORY.md mudou durante a escrita; tente de novo.");
  }
}
