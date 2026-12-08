import { describe, expect, it } from "vitest";
import { attachmentName, handleApi } from "../src/routes";

const ID = "ana-silva";
const B = `patients/${ID}/`;

function fakeBucket(seed: string[]) {
  const store = new Map<string, { bytes: number; contentType?: string; meta?: Record<string, string> }>(seed.map((k) => [k, { bytes: 1 }]));
  const bucket = {
    async head(key: string) {
      return store.has(key) ? { key } : null;
    },
    async list(opts: { prefix?: string; delimiter?: string; limit?: number }) {
      const keys = [...store.keys()].filter((k) => k.startsWith(opts.prefix ?? "")).sort();
      const dirs = new Set<string>();
      if (opts.delimiter) for (const k of keys) {
        const at = k.indexOf("/", (opts.prefix ?? "").length);
        if (at > 0) dirs.add(k.slice(0, at + 1));
      }
      return { objects: keys.map((key) => ({ key, size: 1 })), truncated: false, delimitedPrefixes: [...dirs] };
    },
    async put(key: string, body: ReadableStream | ArrayBuffer, opts: { onlyIf?: Headers; httpMetadata?: { contentType?: string }; customMetadata?: Record<string, string> }) {
      if (opts.onlyIf?.get("If-None-Match") === "*" && store.has(key)) return null;
      const bytes = body instanceof ArrayBuffer ? body.byteLength : (await new Response(body).arrayBuffer()).byteLength;
      store.set(key, { bytes, contentType: opts.httpMetadata?.contentType, meta: opts.customMetadata });
      return { key };
    },
  };
  return { store, env: { BUCKET: bucket } as unknown as Env };
}

const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

function put(env: Env, id: string, name: string, content: string | null, type = "application/pdf") {
  const path = `/api/patients/${id}/anexos/${encodeURIComponent(name)}`;
  const headers: Record<string, string> = { "content-type": type };
  if (content !== null) headers["content-length"] = String(new TextEncoder().encode(content).byteLength);
  return handleApi(new Request(`https://ask.test${path}`, { method: "PUT", headers, body: content }), env, path);
}

describe("PUT /api/patients/:id/anexos/:nome", () => {
  it("documento vai para arquivos/<tipo>/ com a data; não sobrescreve", async () => {
    const { env, store } = fakeBucket([`${B}MEMORY.md`]);
    const a = await put(env, ID, "Exame de sangue.pdf", "%PDF");
    expect(a?.status).toBe(201);
    expect(await a?.json()).toEqual({ caminho: `arquivos/exames/${hoje}-Exame de sangue.pdf`, chave: `${B}arquivos/exames/${hoje}-Exame de sangue.pdf`, bytes: 4, audio: false });
    expect(store.get(`${B}arquivos/exames/${hoje}-Exame de sangue.pdf`)).toMatchObject({ bytes: 4, contentType: "application/pdf", meta: { origem: "medico", originalName: "Exame de sangue.pdf" } });
    const b = (await (await put(env, ID, "Exame de sangue.pdf", "%PDF2"))?.json()) as { caminho: string };
    expect(b.caminho).toBe(`arquivos/exames/${hoje}-Exame de sangue-2.pdf`);
    expect(store.get(`${B}arquivos/exames/${hoje}-Exame de sangue.pdf`)?.bytes).toBe(4);
  });

  it("áudio vai para a pasta da consulta do dia, a que já existe ou a data", async () => {
    const semPasta = fakeBucket([`${B}MEMORY.md`]);
    expect(((await (await put(semPasta.env, ID, "gravacao.m4a", "audio", "audio/mp4"))?.json()) as { caminho: string; audio: boolean })).toMatchObject({ caminho: `${hoje}/gravacao.m4a`, audio: true });
    const comPasta = fakeBucket([`${B}${hoje}_1/outro.txt`]);
    expect(((await (await put(comPasta.env, ID, "gravacao.m4a", "audio", "audio/mp4"))?.json()) as { caminho: string })).toMatchObject({ caminho: `${hoje}_1/gravacao.m4a` });
  });

  it("recusa paciente sem pasta, nome inválido e corpo vazio", async () => {
    const { env } = fakeBucket([`${B}MEMORY.md`]);
    expect((await put(env, "ninguem", "a.pdf", "x"))?.status).toBe(404);
    expect((await put(env, ID, ".oculto", "x"))?.status).toBe(400);
    expect((await put(env, ID, "sem-extensao", "x"))?.status).toBe(400);
    expect((await put(env, ID, "a.pdf", null))?.status).toBe(411);
  });

  it("nome de arquivo: tira barras e mantém só o final", () => {
    expect(attachmentName(encodeURIComponent("../../etc/passwd.txt"))).toBeNull();
    expect(attachmentName(encodeURIComponent("pasta/exame.pdf"))).toBe("pasta exame.pdf");
    expect(attachmentName("%E0%A4%A")).toBeNull();
  });
});
