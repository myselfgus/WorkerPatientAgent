import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleApi } from "../src/routes";

// Browser Rendering falso: as rotas só chamam readPage/renderPdf de src/browser.ts.
const browser = vi.hoisted(() => ({
  readPage: vi.fn(async (_env: unknown, url: URL) => ({ titulo: "Exemplo", markdown: `# Exemplo\n\nde ${url.hostname}`, capturaBase64: "AAAA" })),
  renderPdf: vi.fn(async () => new TextEncoder().encode("%PDF-1.7 falso").buffer),
}));
vi.mock("../src/browser", () => ({ ...browser, UrlRecusada: class UrlRecusada extends Error {} }));

interface Stored {
  body: Uint8Array;
  contentType?: string;
}

function fakeBucket(seed: Record<string, string> = {}) {
  const store = new Map<string, Stored>();
  const enc = new TextEncoder();
  for (const [k, v] of Object.entries(seed)) store.set(k, { body: enc.encode(v) });
  const bucket = {
    async get(key: string) {
      const o = store.get(key);
      if (!o) return null;
      return {
        key,
        size: o.body.byteLength,
        body: new Blob([o.body]).stream(),
        httpMetadata: { contentType: o.contentType },
        arrayBuffer: async () => o.body.slice().buffer,
        text: async () => new TextDecoder().decode(o.body),
      };
    },
    async put(key: string, value: string | ArrayBuffer, opts?: { onlyIf?: Headers; httpMetadata?: { contentType?: string } }) {
      // Só a forma documentada: Headers com If-None-Match "*".
      if (opts?.onlyIf instanceof Headers && opts.onlyIf.get("If-None-Match") === "*" && store.has(key)) return null;
      const body = typeof value === "string" ? enc.encode(value) : new Uint8Array(value);
      store.set(key, { body, contentType: opts?.httpMetadata?.contentType });
      return { key };
    },
    async list(opts: { prefix?: string; cursor?: string; limit?: number }) {
      const keys = [...store.keys()].filter((k) => k.startsWith(opts.prefix ?? "")).sort();
      const objects = keys.slice(0, opts.limit ?? 1000).map((key) => ({ key, size: store.get(key)!.body.byteLength }));
      return { objects, truncated: false, delimitedPrefixes: [] };
    },
  };
  return { bucket, store };
}

function setup(seed: Record<string, string> = { "patients/ana-silva/MEMORY.md": "x" }) {
  const { bucket, store } = fakeBucket(seed);
  const env = { BUCKET: bucket } as unknown as Env;
  const call = (method: string, path: string, body?: unknown) =>
    handleApi(
      new Request(`https://ask.test${path}`, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }),
      env,
      new URL(`https://ask.test${path}`).pathname,
    );
  return { call, store };
}

describe("GET /api/patients/:id/files", () => {
  it("recusa caminho com traversal codificado", async () => {
    const { call } = setup();
    const res = await call("GET", "/api/patients/ana-silva/files/..%2fbruno/MEMORY.md");
    expect(res?.status).toBe(400);
  });

  it("404 para paciente/arquivo inexistente", async () => {
    const { call } = setup();
    expect((await call("GET", "/api/patients/nao-existe/files/a.pdf"))?.status).toBe(404);
  });

  it("lista só arquivos com tipo conhecido e serve os bytes", async () => {
    const { call } = setup({ "patients/ana-silva/MEMORY.md": "oi", "patients/ana-silva/x.bin": "z" });
    const list = await call("GET", "/api/patients/ana-silva/files");
    expect(list?.headers.get("cache-control")).toBe("no-store");
    expect(await list?.json()).toEqual([{ caminho: "MEMORY.md", bytes: 2, tipo: "text/markdown; charset=utf-8" }]);
    const file = await call("GET", "/api/patients/ana-silva/files/MEMORY.md");
    expect(file?.status).toBe(200);
    expect(file?.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(await file?.text()).toBe("oi");
    expect(file?.headers.get("x-content-type-options")).toBe("nosniff");
    expect(file?.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
  });

  it("serve arquivo acima de 25 MB em stream (o limite fica no cliente)", async () => {
    const { call } = setup({ "patients/ana-silva/MEMORY.md": "x", "patients/ana-silva/grande.pdf": "a".repeat(26 * 1024 * 1024) });
    const res = await call("GET", "/api/patients/ana-silva/files/grande.pdf");
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-length")).toBe(String(26 * 1024 * 1024));
    expect((await res!.arrayBuffer()).byteLength).toBe(26 * 1024 * 1024);
  });

  it("não é rota dela", async () => {
    const { call } = setup();
    expect(await call("GET", "/api/models")).toBeNull();
  });
});

describe("POST /api/patients/:id/documentos", () => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());

  it("sufixa -2 em colisão", async () => {
    const { call, store } = setup();
    const a = await call("POST", "/api/patients/ana-silva/documentos", { nome: "Relatório", formato: "md", conteudo: "# a" });
    const b = await call("POST", "/api/patients/ana-silva/documentos", { nome: "Relatório", formato: "md", conteudo: "# b" });
    expect(a?.status).toBe(201);
    expect(await a?.json()).toEqual({ caminho: `arquivos/atestados/${today}-relatorio.md` });
    expect(await b?.json()).toEqual({ caminho: `arquivos/atestados/${today}-relatorio-2.md` });
    expect(store.size).toBe(3);
  });

  it("decodifica base64 para formatos binários", async () => {
    const { call, store } = setup();
    const res = await call("POST", "/api/patients/ana-silva/documentos", { nome: "x", formato: "pdf", conteudo: btoa("PDF!") });
    expect(res?.status).toBe(201);
    expect(new TextDecoder().decode(store.get(`patients/ana-silva/arquivos/outros/${today}-x.pdf`)!.body)).toBe("PDF!");
  });

  it("400 para formato inválido", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/patients/ana-silva/documentos", { nome: "x", formato: "exe", conteudo: "a" }))?.status).toBe(400);
  });

  it("404 para paciente inexistente", async () => {
    const { call } = setup();
    expect((await call("POST", "/api/patients/nao-existe/documentos", { nome: "x", formato: "md", conteudo: "a" }))?.status).toBe(404);
  });

  it("413 para corpo em stream sem content-length acima de 35 MB", async () => {
    const { bucket } = fakeBucket({ "patients/ana-silva/MEMORY.md": "x" });
    const env = { BUCKET: bucket } as unknown as Env;
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ >= 40) c.close();
        else c.enqueue(chunk);
      },
    });
    const req = new Request("https://ask.test/api/patients/ana-silva/documentos", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as RequestInit);
    expect(req.headers.get("content-length")).toBeNull();
    expect((await handleApi(req, env, "/api/patients/ana-silva/documentos"))?.status).toBe(413);
  });

  it("415 sem content-type application/json", async () => {
    const { bucket } = fakeBucket({ "patients/ana-silva/MEMORY.md": "x" });
    const req = new Request("https://ask.test/api/patients/ana-silva/documentos", { method: "POST", body: JSON.stringify({ nome: "x", formato: "md", conteudo: "a" }) });
    expect((await handleApi(req, { BUCKET: bucket } as unknown as Env, "/api/patients/ana-silva/documentos"))?.status).toBe(415);
  });

  it("413 quando o conteúdo decodificado passa de 25 MB", async () => {
    const { call } = setup();
    const conteudo = "A".repeat(36350636);
    expect((await call("POST", "/api/patients/ana-silva/documentos", { nome: "x", formato: "pdf", conteudo }))?.status).toBe(413);
  });
});

describe("POST /api/web/read", () => {
  const env = { BROWSER: {} } as unknown as Env;
  const post = (body: unknown) =>
    handleApi(new Request("https://ask.test/api/web/read", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env, "/api/web/read");
  beforeEach(() => {
    browser.readPage.mockClear();
  });

  it("recusa URL interna sem chamar o browser", async () => {
    const res = await post({ url: "http://10.0.0.1" });
    expect(res?.status).toBe(400);
    expect(browser.readPage).not.toHaveBeenCalled();
  });

  it("devolve o markdown do browser para URL pública", async () => {
    const res = await post({ url: "https://exemplo.org" });
    expect(res?.status).toBe(200);
    expect(res?.headers.get("cache-control")).toBe("no-store");
    expect(await res?.json()).toEqual({ url: "https://exemplo.org/", titulo: "Exemplo", markdown: "# Exemplo\n\nde exemplo.org", capturaBase64: "AAAA" });
  });

  it("redirect para destino interno vira 400", async () => {
    browser.readPage.mockRejectedValueOnce(Object.assign(new Error("x"), { name: "UrlRecusada" }));
    expect((await post({ url: "https://exemplo.org" }))?.status).toBe(400);
  });

  it("415 sem content-type JSON, sem chamar o browser", async () => {
    const req = new Request("https://ask.test/api/web/read", { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ url: "https://exemplo.org" }) });
    expect((await handleApi(req, env, "/api/web/read"))?.status).toBe(415);
    const pdf = new Request("https://ask.test/api/render/pdf", { method: "POST", body: JSON.stringify({ html: "<p>x</p>" }) });
    expect((await handleApi(pdf, env, "/api/render/pdf"))?.status).toBe(415);
    expect(browser.readPage).not.toHaveBeenCalled();
  });

  it("timeout de 20 s vira 504", async () => {
    browser.readPage.mockRejectedValueOnce(Object.assign(new Error("Navigation timeout"), { name: "TimeoutError" }));
    expect((await post({ url: "https://exemplo.org" }))?.status).toBe(504);
  });
});

describe("POST /api/render/pdf", () => {
  const env = { BROWSER: {} } as unknown as Env;
  const post = (body: unknown) =>
    handleApi(new Request("https://ask.test/api/render/pdf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), env, "/api/render/pdf");

  it("devolve application/pdf", async () => {
    const res = await post({ html: "<h1>T</h1>", titulo: "T" });
    expect(res?.status).toBe(200);
    expect(res?.headers.get("content-type")).toBe("application/pdf");
    expect(await res?.text()).toBe("%PDF-1.7 falso");
    expect(browser.renderPdf).toHaveBeenCalledWith(env, "<h1>T</h1>", "T");
  });

  it("recusa corpo sem html", async () => {
    expect((await post({ titulo: "T" }))?.status).toBe(400);
  });
});
