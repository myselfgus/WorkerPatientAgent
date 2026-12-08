import { describe, expect, it, vi } from "vitest";
import { MEMORIES, cleanKey, fit, recallAll, sameName, siblingTools, wtmSlug } from "../src/siblings";

const SLUG = "ana-beatriz-souza";

type Exec = (input: Record<string, unknown>) => Promise<unknown>;
function run(env: Record<string, unknown>, name: keyof ReturnType<typeof siblingTools>, input: Record<string, unknown> = {}) {
  const t = siblingTools(env as unknown as Env, SLUG)[name] as unknown as { execute: Exec };
  return t.execute(input);
}

function job(over: Record<string, unknown> = {}) {
  return {
    id: "tx-1",
    patient_slug: SLUG,
    consulta: "2026-05-04_1",
    audio_key: `patients/${SLUG}/2026-05-04_1/ABS_2026-05-04.m4a`,
    transcript_key: `patients/${SLUG}/2026-05-04_1/wtm/transcricao.txt`,
    transcript_chars: 12,
    status: "completed",
    error: null,
    created_at: "2026-05-04T12:00:00Z",
    completed_at: "2026-05-04T12:05:00Z",
    ...over,
  };
}

describe("memórias", () => {
  it("consulta o perfil do slug em cada namespace e junta as respostas com a origem", async () => {
    const seen: string[] = [];
    const ns = (answer: string) => ({
      getProfile: async (id: string) => {
        seen.push(id);
        return { recall: async () => ({ answer }) };
      },
    });
    const env = { MEMORY: ns("do wsk"), WTM_MEMORY: ns("do wtm"), WSM_MEMORY: ns(""), WLS_MEMORY: ns("do wls"), CLIENTES_MEMORY: ns("do cadastro") };
    const out = await recallAll(env as unknown as Env, SLUG, "medicações");
    expect(seen).toEqual(MEMORIES.map(() => SLUG));
    expect(out).toContain("Memória do WSK:\ndo wsk");
    expect(out).toContain("WTM");
    expect(out).toContain("do wls");
    expect(out).toContain("do cadastro");
    expect(out).not.toContain("WSM");
  });

  it("uma memória que falha ou falta não derruba as outras", async () => {
    const env = {
      MEMORY: { getProfile: async () => ({ recall: async () => ({ answer: "ok" }) }) },
      WTM_MEMORY: { getProfile: async () => { throw new Error("fora do ar"); } },
    };
    expect(await recallAll(env as unknown as Env, SLUG, "x")).toBe("Memória do WSK:\nok");
  });

  it("sem resposta em nenhuma, diz que não encontrou", async () => {
    expect(await recallAll({} as unknown as Env, SLUG, "x")).toBe("Nenhuma memória relevante encontrada.");
  });

  it("não há mais ligação com o ancis nem com o wla", () => {
    expect(MEMORIES.map((m) => m.binding).join(" ")).not.toMatch(/ANCIS|WLA/i);
  });
});

describe("transcricao (wtm)", () => {
  it("lista só as transcrições deste paciente", async () => {
    const fetch = vi.fn(async (_url: string) => Response.json({ transcriptions: [job(), job({ id: "tx-2", patient_slug: "outra-pessoa" })] }));
    const out = (await run({ WTM_HTTP: { fetch } }, "transcricao", { acao: "listar" })) as { jobId: string }[];
    expect(fetch.mock.calls[0]![0]).toBe(`https://wtm.internal/api/transcriptions?patient=${SLUG}&limit=100`);
    expect(out.map((j) => j.jobId)).toEqual(["tx-1"]);
  });

  it("lê transcrição de outra pasta e avisa de onde é", async () => {
    const WTM = { get: async () => job({ patient_slug: "outra-pessoa", transcript: "texto" }) };
    expect(await run({ WTM }, "transcricao", { acao: "texto", jobId: "tx-9" })).toMatchObject({ paciente: "outra-pessoa", deOutraPasta: true, texto: "texto" });
    expect(await run({ WTM: { get: async () => null } }, "transcricao", { acao: "status", jobId: "tx-0" })).toEqual({ erro: "Transcrição não encontrada." });
  });

  it("lê o texto de uma transcrição do paciente", async () => {
    const get = vi.fn(async () => job({ transcript: "Médico: oi" }));
    const out = (await run({ WTM: { get } }, "transcricao", { acao: "texto", jobId: "tx-1" })) as { texto: string };
    expect(get).toHaveBeenCalledWith("tx-1", true);
    expect(out.texto).toBe("Médico: oi");
  });

  it("manda transcrever áudio de qualquer lugar do wai-bucket", async () => {
    const transcribe = vi.fn(async (key: string) => ({ created: true, job: job({ status: "queued", audio_key: key, patient_slug: key.startsWith(`patients/${SLUG}/`) ? SLUG : "sem-paciente" }) }));
    const env = { WTM: { transcribe } };
    const fora = (await run(env, "transcricao", { acao: "transcrever", audioKey: "/envios/gravacao.m4a" })) as { novo: boolean; deOutraPasta: boolean };
    expect(transcribe).toHaveBeenCalledWith("envios/gravacao.m4a", { force: false });
    expect(fora).toMatchObject({ novo: true, deOutraPasta: true });
    const dentro = (await run(env, "transcricao", { acao: "transcrever", audioKey: `patients/${SLUG}/2026-05-04_1/a.m4a` })) as { deOutraPasta: boolean };
    expect(dentro.deOutraPasta).toBe(false);
    expect(await run(env, "transcricao", { acao: "transcrever", audioKey: `patients/${SLUG}/../x/a.m4a` })).toEqual({ erro: "Informe audioKey (chave do áudio no wai-bucket)." });
  });

  it("falha do wtm vira erro legível, não exceção", async () => {
    const fetch = async () => new Response("boom", { status: 500 });
    const out = (await run({ WTM_HTTP: { fetch } }, "transcricao", { acao: "listar" })) as { erro: string };
    expect(out.erro).toMatch(/^WTM: wtm \/api\/transcriptions: 500/);
  });
});

describe("documentacao (wsm)", () => {
  it("usa sempre o slug deste paciente; a fonte é a transcrição da consulta, não o áudio", async () => {
    const WSM = { listRuns: vi.fn(async () => []), consult: vi.fn(async () => ({ answer: "a" })), start: vi.fn(async () => ({ runId: "wsm_1" })) };
    await run({ WSM }, "documentacao", { acao: "listar" });
    await run({ WSM }, "documentacao", { acao: "consultar", pergunta: "o que falta?" });
    expect(WSM.listRuns).toHaveBeenCalledWith({ patientId: SLUG });
    expect(WSM.consult).toHaveBeenCalledWith({ patientId: SLUG, message: "o que falta?" });
    const fora = (await run({ WSM }, "documentacao", { acao: "iniciar", sourceKey: "patients/outra-pessoa/2026-05-04_1/a.m4a" })) as { erro: string };
    expect(fora.erro).toContain("trazer_arquivo");
    expect(WSM.start).not.toHaveBeenCalled();
    const bucket = (keys: string[]) => ({ head: async (k: string) => (keys.includes(k) ? { key: k } : null) });
    const transcricao = `patients/${SLUG}/2026-05-04/wtm/transcricao.txt`;
    await run({ WSM, BUCKET: bucket([transcricao]) }, "documentacao", { acao: "iniciar", sourceKey: `patients/${SLUG}/2026-05-04/a.m4a` });
    expect(WSM.start).toHaveBeenCalledWith({ patientId: SLUG, sourceKey: transcricao });
    const sem = (await run({ WSM, BUCKET: bucket([]) }, "documentacao", { acao: "iniciar", sourceKey: `patients/${SLUG}/2026-05-04/a.m4a` })) as { erro: string };
    expect(sem.erro).toContain("transcricao");
    expect(WSM.start).toHaveBeenCalledTimes(1);
  });
});

describe("trazer_arquivo", () => {
  function bucket(seed: Record<string, string>) {
    const store = new Map(Object.entries(seed));
    const meta = new Map<string, Record<string, string>>();
    return {
      store,
      meta,
      head: async (k: string) => (store.has(k) ? { key: k } : null),
      get: async (k: string) => (store.has(k) ? { body: store.get(k)!, size: store.get(k)!.length, httpMetadata: { contentType: "audio/mp4" }, customMetadata: { patientName: "X" } } : null),
      put: async (k: string, body: string, o: { customMetadata: Record<string, string> }) => (store.set(k, body), meta.set(k, o.customMetadata), { key: k }),
    };
  }

  it("copia de outra pasta para a consulta do paciente, sem apagar a origem", async () => {
    const BUCKET = bucket({ "patients/outra-pessoa/2026-05-04/a.m4a": "audio" });
    const out = await run({ BUCKET }, "trazer_arquivo", { origem: "patients/outra-pessoa/2026-05-04/a.m4a", consulta: "2026-06-01" });
    const to = `patients/${SLUG}/2026-06-01/a.m4a`;
    expect(out).toEqual({ chave: to, copiado: true, bytes: 5, origem: "patients/outra-pessoa/2026-05-04/a.m4a" });
    expect(BUCKET.store.get(to)).toBe("audio");
    expect(BUCKET.store.has("patients/outra-pessoa/2026-05-04/a.m4a")).toBe(true);
    expect(BUCKET.meta.get(to)).toMatchObject({ origem: "patients/outra-pessoa/2026-05-04/a.m4a", trazidoPor: "wsk", patientName: "X" });
  });

  it("sem consulta, usa a de hoje; não sobrescreve; origem inexistente e consulta inválida dão erro", async () => {
    const BUCKET = bucket({ "envios/b.txt": "t", [`patients/${SLUG}/2026-06-01/b.txt`]: "já existe" });
    const hoje = (await run({ BUCKET }, "trazer_arquivo", { origem: "envios/b.txt" })) as { chave: string };
    expect(hoje.chave).toMatch(new RegExp(`^patients/${SLUG}/\\d{4}-\\d{2}-\\d{2}/b\\.txt$`));
    expect(await run({ BUCKET }, "trazer_arquivo", { origem: "envios/b.txt", consulta: "2026-06-01" })).toMatchObject({ erro: expect.stringContaining("Já existe") });
    expect(BUCKET.store.get(`patients/${SLUG}/2026-06-01/b.txt`)).toBe("já existe");
    expect(await run({ BUCKET }, "trazer_arquivo", { origem: "envios/nada.txt", consulta: "2026-06-02" })).toMatchObject({ erro: expect.stringContaining("não encontrado") });
    expect(await run({ BUCKET }, "trazer_arquivo", { origem: "envios/b.txt", consulta: "../x" })).toMatchObject({ erro: expect.stringContaining("Consulta inválida") });
    expect(await run({ BUCKET }, "trazer_arquivo", { origem: "envios/b.txt", consulta: "2026-06-03", nome: "../../fora.txt" })).toEqual({ erro: "Nome de arquivo inválido." });
  });
});

describe("mover_arquivo e mover_para_lixo", () => {
  function bucket(seed: Record<string, string>) {
    const store = new Map(Object.entries(seed));
    return {
      store,
      head: async (k: string) => (store.has(k) ? { key: k } : null),
      get: async (k: string) => (store.has(k) ? { body: store.get(k)!, size: store.get(k)!.length, httpMetadata: {}, customMetadata: {} } : null),
      put: async (k: string, body: string) => (store.set(k, body), { key: k }),
      delete: async (k: string) => void store.delete(k),
    };
  }
  const P = `patients/${SLUG}/`;

  it("move dentro da pasta sem sobrescrever", async () => {
    const BUCKET = bucket({ [`${P}2026-06-01/a.m4a`]: "audio", [`${P}2026-06-02/b.m4a`]: "outro" });
    expect(await run({ BUCKET }, "mover_arquivo", { de: "2026-06-01/a.m4a", para: "2026-06-02/b.m4a" })).toMatchObject({ erro: "Já existe um arquivo no destino." });
    expect(await run({ BUCKET }, "mover_arquivo", { de: "2026-06-01/a.m4a", para: "2026-06-03/a.m4a" })).toEqual({ movido: true, de: "2026-06-01/a.m4a", para: "2026-06-03/a.m4a", bytes: 5 });
    expect(BUCKET.store.get(`${P}2026-06-03/a.m4a`)).toBe("audio");
    expect(BUCKET.store.has(`${P}2026-06-01/a.m4a`)).toBe(false);
    expect(await run({ BUCKET }, "mover_arquivo", { de: "../outra-pessoa/x", para: "y" })).toMatchObject({ erro: expect.stringContaining("Caminho inválido") });
    expect(await run({ BUCKET }, "mover_arquivo", { de: "nada.txt", para: "y.txt" })).toMatchObject({ erro: expect.stringContaining("não encontrado") });
  });

  it("lixeira: o arquivo sai da pasta e fica em .trash/ com a chave original", async () => {
    const BUCKET = bucket({ [`${P}2026-06-01/a.m4a`]: "audio" });
    const out = (await run({ BUCKET }, "mover_para_lixo", { caminho: "2026-06-01/a.m4a" })) as { naLixeira: boolean; lixeira: string };
    expect(out.naLixeira).toBe(true);
    expect(out.lixeira).toMatch(new RegExp(`^\\.trash/\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z/${P}2026-06-01/a\\.m4a$`));
    expect(BUCKET.store.get(out.lixeira)).toBe("audio");
    expect(BUCKET.store.has(`${P}2026-06-01/a.m4a`)).toBe(false);
    expect(await run({ BUCKET }, "mover_para_lixo", { caminho: ".agents/MEMORY.md" })).toMatchObject({ erro: expect.stringContaining("MEMORY.md") });
  });
});

describe("painel_linguistico (wls)", () => {
  it("devolve a leitura pronta sem os campos de rastreabilidade", async () => {
    const registro = { id: "r1", status: "pronta", criada_em: "a", concluida_em: "b", modelo: "m", leitura: { resumo: "texto" }, erro: null, entradas: [{ chave: "x" }], uso: {} };
    const WLS = { leitura: vi.fn(async () => ({ atual: registro, pronta: registro })) };
    const out = (await run({ WLS }, "painel_linguistico", { acao: "leitura" })) as { leitura: unknown; pronta: Record<string, unknown> };
    expect(WLS.leitura).toHaveBeenCalledWith(SLUG);
    expect(out.leitura).toEqual({ resumo: "texto" });
    expect(out.pronta).not.toHaveProperty("entradas");
  });

  it("gerar_leitura só força quando pedido", async () => {
    const WLS = { gerarLeitura: vi.fn(async () => ({ atual: null, pronta: null })) };
    await run({ WLS }, "painel_linguistico", { acao: "gerar_leitura" });
    expect(WLS.gerarLeitura).toHaveBeenCalledWith(SLUG, false);
  });
});

describe("gravacoes_teleconsulta (dr-clientes)", () => {
  it("mostra as gravações paradas deste paciente", async () => {
    const pendencias = vi.fn(async () => [{ sessionId: "s1", desde: "2026-11-12T13:00:00Z", arquivo: "Ana.m4a", pastaSugerida: null, candidatas: ["ana-souza", SLUG] }]);
    const out = (await run({ CLIENTES: { pendencias } }, "gravacoes_teleconsulta")) as { paradas: unknown[] };
    expect(pendencias).toHaveBeenCalledWith(SLUG);
    expect(out.paradas).toHaveLength(1);
    expect(await run({ CLIENTES: { pendencias: async () => [] } }, "gravacoes_teleconsulta")).toMatchObject({ paradas: [] });
  });
});

describe("cadastro (dr-clientes)", () => {
  const row = { userId: "u-1", slug: SLUG, nome: "Ana Beatriz Souza", email: "a@b.c", whatsapp: "5511999999999", cpf: "12345678909", meetingId: "m-1" };

  it("acha o cadastro pelo slug exato e não devolve o CPF", async () => {
    const search = vi.fn(async () => [{ ...row, slug: `${SLUG}-2`, userId: "u-2" }, row]);
    const out = (await run({ CLIENTES: { search } }, "cadastro")) as Record<string, unknown>;
    expect(search).toHaveBeenCalledWith(SLUG);
    expect(out).toEqual({ cadastrado: true, userId: "u-1", nome: "Ana Beatriz Souza", email: "a@b.c", whatsapp: "5511999999999", fichaPreenchida: true, salaDeTeleconsulta: true });
    expect(JSON.stringify(out)).not.toContain("12345678909");
  });

  it("cadastro com nome mais curto que o da pasta aparece como parecido, para confirmar", async () => {
    const curto = { ...row, slug: "ana-souza", userId: "u-7", nome: "Ana Souza" };
    const outro = { ...row, slug: "ana-paula-souza-lima", userId: "u-8", nome: "Ana Paula Souza Lima" };
    const search = vi.fn(async (q: string) => (q === SLUG ? [] : [curto, outro, curto]));
    const out = (await run({ CLIENTES: { search } }, "cadastro")) as { cadastrado: boolean; parecidos: { nomeNoCadastro: string; userId: string }[] };
    expect(search).toHaveBeenCalledWith("ana souza");
    expect(out.cadastrado).toBe(false);
    expect(out.parecidos.map((p) => p.nomeNoCadastro)).toEqual(["ana-souza"]);
    expect(JSON.stringify(out)).not.toContain("12345678909");
  });

  it("pasta sem cadastro", async () => {
    const search = async () => [{ ...row, userId: null, cpf: "", meetingId: null }];
    expect(await run({ CLIENTES: { search } }, "cadastro")).toMatchObject({ cadastrado: false });
  });

  it("binding ausente", async () => {
    expect(await run({}, "cadastro")).toEqual({ erro: "Binding CLIENTES não configurado." });
  });
});

describe("utilitários", () => {
  it("fit corta o que não cabe e avisa", () => {
    expect(fit({ a: 1 })).toEqual({ a: 1 });
    expect(fit("x".repeat(50), 10)).toEqual({ cortado: true, de: 52, json: '"xxxxxxxxx' });
  });

  it("sameName: mesmo primeiro nome e as palavras do mais curto, na ordem, no mais longo", () => {
    expect(sameName("ana-souza", "ana-beatriz-souza")).toBe(true);
    expect(sameName("ana-beatriz-souza", "ana-souza")).toBe(true);
    expect(sameName("ana-souza", "mariana-souza")).toBe(false);
    expect(sameName("ana-lima", "ana-beatriz-souza")).toBe(false);
    expect(sameName("ana", "ana-beatriz-souza")).toBe(false);
  });

  it("cleanKey recusa só caminho malformado", () => {
    expect(cleanKey("/envios/a.m4a")).toBe("envios/a.m4a");
    expect(cleanKey("a/../b")).toBeNull();
    expect(cleanKey("a//b")).toBeNull();
    expect(cleanKey("  ")).toBeNull();
  });

  it("wtmSlug é o slugify do wtm", () => {
    expect(wtmSlug("Ana Beatriz  Souza")).toBe(SLUG);
    expect(wtmSlug("José_da-Sílva")).toBe("jose-da-silva");
  });
});
