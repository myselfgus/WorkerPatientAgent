import { describe, expect, it } from "vitest";

import { isPatientId, patientLabel, selectContextKeys } from "../src/context";
import { parseMessages } from "../src/messages";
import { GEMINI_MODELS, isGemini, parseModel } from "../src/models";
import { appendToSection, safeRelative, wskSection } from "../src/patient-files";
import { eventsFromLine, modelEvents } from "../src/stream";
import { autenticacao, endereco } from "../src/vertex";

describe("parseMessages", () => {
  it("aceita conversa válida", () =>
    expect(parseMessages({ messages: [{ role: "user", content: " oi " }] })).toEqual([{ role: "user", content: "oi" }]));
  it("rejeita papel system vindo do cliente", () =>
    expect(parseMessages({ messages: [{ role: "system", content: "x" }, { role: "user", content: "y" }] })).toBeNull());
  it("rejeita se a última não for do usuário", () =>
    expect(parseMessages({ messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] })).toBeNull());
  it("rejeita texto grande demais", () =>
    expect(parseMessages({ messages: [{ role: "user", content: "x".repeat(200_001) }] })).toBeNull());
  it("rejeita corpo inválido", () => {
    expect(parseMessages(null)).toBeNull();
    expect(parseMessages({ messages: [] })).toBeNull();
  });
  it("mantém só as últimas 100 mensagens", () => {
    const msgs = Array.from({ length: 105 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` }));
    expect(parseMessages({ messages: msgs })).toHaveLength(100);
  });
});

describe("parseModel", () => {
  it("usa glm-5.3 por padrão", () => expect(parseModel(undefined)).toBe("glm-5.3"));
  it("aceita modelos conhecidos", () => {
    expect(parseModel("inkling-2-small")).toBe("inkling-2-small");
    expect(parseModel("deepseek-v4.1-flash")).toBe("deepseek-v4.1-flash");
  });
  it("rejeita desconhecido e chaves herdadas", () => {
    expect(parseModel("gpt")).toBeNull();
    expect(parseModel("toString")).toBeNull();
  });
});

describe("modelos do Gemini", () => {
  it("lista só os Gemini 4, direto no Vertex AI", () => {
    expect([...GEMINI_MODELS]).toEqual(["gemini-4-hydrogen", "gemini-4-argon", "gemini-4-carbon", "gemini-4-neon"]);
    expect(isGemini("gemini-4-carbon")).toBe(true);
    expect(isGemini("glm-5.3")).toBe(false);
    expect(parseModel("gemini-3.8-flash")).toBeNull();
  });
});

describe("endereco do Gemini", () => {
  const env = {
    GCP_PROJECT_ID: "zerozero44",
    GEMINI_API_BASE: "https://aiplatform.googleapis.com",
    GEMINI_MODEL: "gemini-4-neon",
    GEMINI_MODEL_RESERVA: "gemini-4-neon",
  } as unknown as Env;
  const raiz = "https://aiplatform.googleapis.com/v1/projects/zerozero44/locations/global/publishers/google/models";

  it("monta o caminho do Vertex como no dr-doctor", () => {
    expect(endereco(env, "generateContent", false, "gemini-4-hydrogen")).toEqual({
      url: `${raiz}/gemini-4-hydrogen:generateContent`,
      modelo: "gemini-4-hydrogen",
    });
    expect(endereco(env, "streamGenerateContent", false, "models/gemini-4-neon").url).toBe(
      `${raiz}/gemini-4-neon:streamGenerateContent?alt=sse`,
    );
  });

  it("usa o modelo reserva quando pedido, e gemini-4-neon como padrão", () => {
    expect(endereco(env, "generateContent", true).modelo).toBe("gemini-4-neon");
    expect(endereco({ GCP_PROJECT_ID: "zerozero44" } as unknown as Env, "generateContent").modelo).toBe("gemini-4-neon");
  });
});

describe("autenticacao do Gemini", () => {
  const comChave = (k: string) => ({ GEMINI_API_KEY: { get: async () => k } }) as unknown as Env;

  it("chave comum vai em x-goog-api-key", async () =>
    expect(await autenticacao(comChave("AIza-teste"))).toEqual({ "x-goog-api-key": "AIza-teste" }));
  it("token OAuth vai em Authorization", async () =>
    expect(await autenticacao(comChave(" ya29.token "))).toEqual({ Authorization: "Bearer ya29.token" }));
});

describe("ids de paciente", () => {
  it("aceita slug e rejeita travessia de caminho", () => {
    expect(isPatientId("maria-da-silva")).toBe(true);
    expect(isPatientId("../x")).toBe(false);
    expect(isPatientId("a/b")).toBe(false);
    expect(isPatientId("..")).toBe(false);
    expect(isPatientId("")).toBe(false);
  });
  it("gera rótulo legível", () => expect(patientLabel("maria-da-silva")).toBe("Maria Da Silva"));
});

describe("selectContextKeys", () => {
  const p = "patients/ana/";
  const keys = [
    `${p}.agents/AGENT.md`,
    `${p}.agents/MEMORY.md`,
    `${p}.agents/config.json`,
    `${p}info.json`,
    `${p}documents/narratives/2026-05-04_1.md`,
    `${p}2026-05-04_1/audio.m4a`,
    `${p}2026-05-04_1/status.json`,
    `${p}2026-05-04_1/transcript.json`,
    `${p}2026-05-04_1/transcript.txt`,
    `${p}2026-05-04_1/normalization-revisions/nrv-2026-08-01-v1/transcript.txt`,
    `${p}2026-05-04_1/normalization-revisions/nrv-2026-08-12-v1/transcript.txt`,
    `${p}2026-05-04_1/normalization-revisions/nrv-2026-08-12-v1/normalization-report.json`,
    `${p}2026-03-01_1/transcript.txt`,
    `${p}2026-02-01_1/transcript-gemini.txt`,
    `${p}2026-01-10_1/Ana C1.txt`,
    `patients/anabela/2026-01-01_1/transcript.txt`,
  ];
  const { keys: selected, sessions } = selectContextKeys("ana", keys);

  it("ordena memória, raiz, documentos e depois sessões em ordem cronológica", () =>
    expect(selected).toEqual([
      `${p}.agents/MEMORY.md`,
      `${p}info.json`,
      `${p}documents/narratives/2026-05-04_1.md`,
      `${p}2026-01-10_1/Ana C1.txt`,
      `${p}2026-02-01_1/transcript-gemini.txt`,
      `${p}2026-03-01_1/transcript.txt`,
      `${p}2026-05-04_1/normalization-revisions/nrv-2026-08-12-v1/transcript.txt`,
    ]));
  it("conta sessões", () => expect(sessions).toBe(4));
  it("não vaza pasta de outro paciente com prefixo parecido", () =>
    expect(selected.some((k) => k.startsWith("patients/anabela/"))).toBe(false));
});

describe("stream", () => {
  it("extrai delta de conteúdo e sinal de raciocínio", () => {
    expect(eventsFromLine('data: {"choices":[{"delta":{"content":"Olá"}}]}')).toEqual([{ type: "delta", text: "Olá" }]);
    expect(eventsFromLine('data: {"choices":[{"delta":{"reasoning_content":"hmm"}}]}')).toEqual([{ type: "thinking" }]);
    expect(eventsFromLine('data: {"response":"x"}')).toEqual([{ type: "delta", text: "x" }]);
    expect(eventsFromLine("data: [DONE]")).toEqual([]);
    expect(eventsFromLine(": ping")).toEqual([]);
  });

  it("transforma o SSE do modelo, mesmo com linhas quebradas entre chunks", async () => {
    const enc = new TextEncoder();
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"a"}}]}\n\ndata: {"choices":[{"delta":{"reasoning_content":"b"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Oi, "}}]}\n\ndata: {"choices":[{"del',
      'ta":{"content":"tudo bem"}}]}\n\ndata: [DONE]\n\n',
    ];
    const upstream = new ReadableStream<Uint8Array>({
      start(c) {
        chunks.forEach((s) => c.enqueue(enc.encode(s)));
        c.close();
      },
    });
    const text = await new Response(modelEvents(upstream, { model: "glm-5.3" })).text();
    const events = text.split("\n\n").filter(Boolean).map((l) => JSON.parse(l.slice(6)));
    expect(events).toEqual([
      { type: "meta", model: "glm-5.3" },
      { type: "thinking" },
      { type: "delta", text: "Oi, " },
      { type: "delta", text: "tudo bem" },
      { type: "done" },
    ]);
  });
});

describe("MEMORY.md", () => {
  const policy = "# Política de memória\n\ntexto do ANCIS\n";
  it("cria a seção do WSK no fim sem tocar no resto", () => {
    const out = appendToSection(policy, "- 2026-09-29 — nota A", "Ana");
    expect(out.startsWith("# Política de memória\n\ntexto do ANCIS")).toBe(true);
    expect(out).toContain("## Registro do WSK\n\n- 2026-09-29 — nota A\n");
  });
  it("acrescenta na própria seção mesmo com outra seção depois", () => {
    const doc = "# X\n\n## Registro do WSK\n\n- a\n\n## Outra\n\nconteúdo\n";
    const out = appendToSection(doc, "- b", "Ana");
    expect(out).toBe("# X\n\n## Registro do WSK\n\n- a\n- b\n\n## Outra\n\nconteúdo\n");
    expect(wskSection(out)).toBe("## Registro do WSK\n\n- a\n- b");
  });
  it("arquivo vazio vira documento novo", () =>
    expect(appendToSection("", "- a", "Ana")).toBe("# Memória — Ana\n\n## Registro do WSK\n\n- a\n"));
  it("sem seção do WSK, wskSection é vazio", () => expect(wskSection(policy)).toBe(""));
});

describe("safeRelative", () => {
  it("aceita caminho de texto dentro da pasta", () => expect(safeRelative("2026-05-04_1/transcript.txt")).toBe("2026-05-04_1/transcript.txt"));
  it("rejeita travessia, binário e vazio", () => {
    expect(safeRelative("../outro/MEMORY.md")).toBeNull();
    expect(safeRelative("a/../../b.md")).toBeNull();
    expect(safeRelative("2026-05-04_1/audio.m4a")).toBeNull();
    expect(safeRelative("")).toBeNull();
    expect(safeRelative("a\\b.md")).toBeNull();
  });
});
