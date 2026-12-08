import { describe, expect, it } from "vitest";
import { chaveArquivo, comSufixo, guardarArquivo, listarArquivos, moverArquivo, nomeSeguro, tipoPeloNome } from "../src/arquivos";

/** R2 mínimo em memória para os testes. */
function bucket() {
  const objs = new Map<string, { data: Uint8Array; httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; uploaded: Date }>();
  const toBytes = async (v: unknown): Promise<Uint8Array> => {
    if (typeof v === "string") return new TextEncoder().encode(v);
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    return new Uint8Array(await new Response(v as ReadableStream).arrayBuffer());
  };
  const meta = (key: string) => {
    const o = objs.get(key)!;
    return { key, size: o.data.byteLength, uploaded: o.uploaded, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata };
  };
  const b = {
    objs,
    async head(key: string) {
      return objs.has(key) ? meta(key) : null;
    },
    async get(key: string) {
      const o = objs.get(key);
      if (!o) return null;
      return { ...meta(key), body: new Response(o.data).body, arrayBuffer: async () => o.data.slice().buffer };
    },
    async put(key: string, v: unknown, opts?: { httpMetadata?: R2HTTPMetadata; customMetadata?: Record<string, string>; onlyIf?: Headers }) {
      if (opts?.onlyIf?.get("If-None-Match") === "*" && objs.has(key)) return null;
      objs.set(key, { data: await toBytes(v), httpMetadata: opts?.httpMetadata, customMetadata: opts?.customMetadata, uploaded: new Date() });
      return meta(key);
    },
    async delete(key: string) {
      objs.delete(key);
    },
    async list({ prefix }: { prefix: string }) {
      return { objects: [...objs.keys()].filter((k) => k.startsWith(prefix)).sort().map(meta), truncated: false };
    },
  };
  return b;
}

describe("arquivos/ do paciente", () => {
  it("nome seguro e tipo pelo nome", () => {
    expect(nomeSeguro("Recibo IRPF ção.pdf")).toBe("Recibo-IRPF-cao.pdf");
    expect(tipoPeloNome("Recibo-IRPF-369.414.26.00123.pdf")).toBe("recibos");
    expect(tipoPeloNome("2026-11-23-atestado-1.pdf")).toBe("atestados");
    expect(tipoPeloNome("2026-11-23-relatorio-escola.pdf")).toBe("atestados");
    expect(tipoPeloNome("receita-1.pdf")).toBe("receitas");
    expect(tipoPeloNome("pedido-de-exames.pdf")).toBe("exames");
    expect(tipoPeloNome("foto.png")).toBe("outros");
  });

  it("chave por tipo e enviados com data e hora", () => {
    expect(chaveArquivo("ana-souza", "recibos", "Recibo 1.pdf")).toBe("patients/ana-souza/arquivos/recibos/Recibo-1.pdf");
    const k = chaveArquivo("ana-souza", "enviados", "exame.pdf", new Date("2026-12-07T21:30:05Z"));
    expect(k).toBe("patients/ana-souza/arquivos/enviados/2026-12-07/183005_exame.pdf");
    expect(comSufixo("patients/a/arquivos/outros/x.pdf", 2)).toBe("patients/a/arquivos/outros/x-2.pdf");
    expect(() => chaveArquivo("../x", "outros", "a.pdf")).toThrow();
  });

  it("grava sem sobrescrever, lista e move para .trash", async () => {
    const env = { BUCKET: bucket() as unknown as R2Bucket };
    const a = await guardarArquivo(env, { slug: "ana", tipo: "recibos", nome: "r.pdf", conteudo: new Uint8Array([1, 2, 3]), origem: "teste" });
    const b = await guardarArquivo(env, { slug: "ana", tipo: "recibos", nome: "r.pdf", conteudo: "abc", origem: "teste" });
    expect(a.key).toBe("patients/ana/arquivos/recibos/r.pdf");
    expect(b.key).toBe("patients/ana/arquivos/recibos/r-2.pdf");
    await expect(guardarArquivo(env, { slug: "ana", tipo: "xpto", nome: "r.pdf", conteudo: "a", origem: "t" })).rejects.toThrow();
    const lista = await listarArquivos(env, "ana", "recibos");
    expect(lista.map((i) => i.key).sort()).toEqual([a.key, b.key].sort());
    expect(lista[0].origem).toBe("teste");

    (env.BUCKET as unknown as ReturnType<typeof bucket>).objs.set("patients/ana/anexos/laudo.pdf", { data: new Uint8Array([9]), uploaded: new Date() });
    const m = await moverArquivo(env, "ana", "patients/ana/anexos/laudo.pdf", "atestados");
    expect(m.key).toBe("patients/ana/arquivos/atestados/laudo.pdf");
    expect(m.lixeira.startsWith(".trash/")).toBe(true);
    const objs = (env.BUCKET as unknown as ReturnType<typeof bucket>).objs;
    expect(objs.has("patients/ana/anexos/laudo.pdf")).toBe(false);
    expect(objs.has(m.lixeira)).toBe(true);
    await expect(moverArquivo(env, "ana", "patients/outro/x.pdf", "outros")).rejects.toThrow();
  });
});
