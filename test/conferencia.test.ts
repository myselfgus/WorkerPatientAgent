import { describe, expect, it } from "vitest";
import { MAX_TENTATIVAS, consultasDaPasta, marca, notaDaConsulta, pastasAlteradas, planejar, recente } from "../src/conferencia";

const S = "ana-beatriz-souza";
const B = `patients/${S}/`;
const HOJE = "2026-11-12";

describe("consultasDaPasta", () => {
  it("lê áudio, transcrição do WTM e documentação do WSM de cada consulta", () => {
    const estados = consultasDaPasta(S, [
      `${B}.agents/MEMORY.md`,
      `${B}documentos/2026-11-01-relatorio.md`,
      `${B}2026-11-10/ABS_2026-11-10.m4a`,
      `${B}2026-11-10/wtm/transcricao.txt`,
      `${B}2026-11-10/wsm/manifest.json`,
      `${B}2026-11-10/wsm/nota-soap.md`,
      `${B}2026-11-11/wtm/transcricao.txt`,
      { key: `${B}2026-11-11/wsm/input.txt`, size: 10, uploaded: new Date() },
      `${B}2026-11-12/ABS_2026-11-12.m4a`,
      `${B}2026-05-04_1/transcript.txt`,
      `patients/outra-pessoa/2026-11-12/x.m4a`,
    ]);
    expect(estados.map((c) => c.consulta)).toEqual(["2026-05-04_1", "2026-11-10", "2026-11-11", "2026-11-12"]);
    expect(estados[0]).toMatchObject({ audios: [], transcricao: `${B}2026-05-04_1/transcript.txt`, documentacao: false });
    expect(estados[1]).toMatchObject({ audios: [`${B}2026-11-10/ABS_2026-11-10.m4a`], transcricao: `${B}2026-11-10/wtm/transcricao.txt`, documentacao: true });
    expect(estados[2]).toMatchObject({ audios: [], transcricao: `${B}2026-11-11/wtm/transcricao.txt`, documentacao: false, documentando: true });
    expect(estados[3]).toMatchObject({ audios: [`${B}2026-11-12/ABS_2026-11-12.m4a`], transcricao: null, documentacao: false, documentando: false });
    expect(marca(estados[1]!)).toBe("a1 t1 d1");
  });

  it("arquivo em wsm/ sem manifest.json gravado há mais de 3 horas: run que falhou, volta a ser falta de documentação", () => {
    const estados = consultasDaPasta(S, [
      `${B}2026-11-09/wtm/transcricao.txt`,
      { key: `${B}2026-11-09/wsm/input.txt`, size: 10, uploaded: new Date(Date.now() - 4 * 60 * 60 * 1000) },
    ]);
    expect(estados[0]).toMatchObject({ consulta: "2026-11-09", documentacao: false, documentando: false });
  });
});

describe("planejar", () => {
  const c = (consulta: string, audios: number, transcricao: boolean, documentacao: boolean, documentando = false) => ({
    consulta,
    audios: Array.from({ length: audios }, (_, i) => `${B}${consulta}/a${i}.m4a`),
    copias: 0,
    transcricao: transcricao ? `${B}${consulta}/wtm/transcricao.txt` : null,
    documentacao,
    documentando,
  });

  it("consulta recente: áudio sem transcrição vai ao WTM; transcrição sem documentação vai ao WSM", () => {
    const plano = planejar([c("2026-11-12", 1, false, false), c("2026-11-10", 1, true, false), c("2026-11-09", 1, true, true)], HOJE);
    expect(plano.transcrever).toEqual([{ consulta: "2026-11-12", audioKey: `${B}2026-11-12/a0.m4a` }]);
    expect(plano.documentar).toEqual([{ consulta: "2026-11-10", sourceKey: `${B}2026-11-10/wtm/transcricao.txt` }]);
    expect(plano.pendencias).toEqual([]);
  });

  it("áudio sem transcrição não vai ao WSM: só transcrever", () => {
    const plano = planejar([c("2026-11-12", 1, false, false)], HOJE);
    expect(plano.transcrever).toHaveLength(1);
    expect(plano.documentar).toEqual([]);
  });

  it("WSM gerando a documentação (wsm/ sem manifest.json): não pede de novo", () => {
    const plano = planejar([c("2026-11-11", 1, true, false, true)], HOJE);
    expect(plano.documentar).toEqual([]);
    expect(plano.pendencias).toEqual([]);
  });

  it("transcrição sem áudio: a fonte da documentação é a transcrição", () => {
    expect(planejar([c("2026-11-11", 0, true, false)], HOJE).documentar).toEqual([{ consulta: "2026-11-11", sourceKey: `${B}2026-11-11/wtm/transcricao.txt` }]);
  });

  it("consulta antiga ou com data no futuro: só conta, não age", () => {
    const plano = planejar([c("2026-05-04_1", 1, false, false), c("2026-06-01", 1, true, false), c("2026-12-25", 1, false, false)], HOJE);
    expect(plano.transcrever).toEqual([]);
    expect(plano.documentar).toEqual([]);
    expect(plano.antigas).toEqual({ semTranscricao: 2, semDocumentacao: 1 });
  });

  it("dois áudios na mesma consulta: não escolhe, deixa pendente", () => {
    const plano = planejar([c("2026-11-12", 2, false, false)], HOJE);
    expect(plano.transcrever).toEqual([]);
    expect(plano.pendencias[0]).toContain("2 áudios de tamanhos diferentes");
  });

  it("áudios de mesmo tamanho na consulta são cópia: conta um só e segue", () => {
    const estados = consultasDaPasta(S, [
      { key: `${B}2026-11-12/a.m4a`, size: 5000 },
      { key: `${B}2026-11-12/a copia.m4a`, size: 5000 },
      { key: `${B}2026-11-11/x.m4a`, size: 100 },
      { key: `${B}2026-11-11/y.m4a`, size: 200 },
    ]);
    expect(estados[1]).toMatchObject({ consulta: "2026-11-12", audios: [`${B}2026-11-12/a copia.m4a`], copias: 1 });
    expect(estados[0]).toMatchObject({ consulta: "2026-11-11", copias: 0 });
    expect(estados[0]!.audios).toHaveLength(2);
    const plano = planejar(estados, HOJE);
    expect(plano.transcrever).toEqual([{ consulta: "2026-11-12", audioKey: `${B}2026-11-12/a copia.m4a` }]);
    expect(plano.pendencias).toHaveLength(1);
  });

  it("para de tentar sozinho depois do limite", () => {
    const plano = planejar([c("2026-11-12", 1, false, false)], HOJE, { "transcrever:2026-11-12": MAX_TENTATIVAS });
    expect(plano.transcrever).toEqual([]);
    expect(plano.pendencias[0]).toContain("já tentei");
  });

  it("recente: de hoje até 7 dias atrás", () => {
    expect(recente("2026-11-12", HOJE)).toBe(true);
    expect(recente("2026-11-05_2", HOJE)).toBe(true);
    expect(recente("2026-11-04", HOJE)).toBe(false);
    expect(recente("2026-11-13", HOJE)).toBe(false);
  });
});

describe("nota e pastas alteradas", () => {
  it("a nota diz onde está cada coisa", () => {
    const nota = notaDaConsulta(S, { consulta: "2026-11-10", audios: [`${B}2026-11-10/a.m4a`], copias: 0, transcricao: `${B}2026-11-10/wtm/transcricao.txt`, documentacao: true, documentando: false });
    expect(nota).toContain("consulta 2026-11-10");
    expect(nota).toContain(`${B}2026-11-10/wtm/transcricao.txt`);
    expect(nota).toContain(`${B}2026-11-10/wsm/`);
    const emAndamento = notaDaConsulta(S, { consulta: "2026-11-11", audios: [], copias: 0, transcricao: `${B}2026-11-11/wtm/transcricao.txt`, documentacao: false, documentando: true });
    expect(emAndamento).toContain("em andamento");
  });

  it("lista só as pastas com arquivo novo desde o corte, percorrendo todas as páginas", async () => {
    const t = (iso: string) => new Date(iso);
    const pages = [
      { objects: [{ key: "patients/a-b/2026-11-12/x.m4a", uploaded: t("2026-11-12T12:00:00Z") }, { key: "patients/c-d/2026-01-01/x.m4a", uploaded: t("2026-01-01T12:00:00Z") }], truncated: true, cursor: "p2" },
      { objects: [{ key: "patients/e-f/.agents/MEMORY.md", uploaded: t("2026-11-12T13:00:00Z") }, { key: "patients/a-b/2026-11-12/wtm/transcricao.txt", uploaded: t("2026-11-12T12:10:00Z") }], truncated: false },
    ];
    let i = 0;
    const bucket = { list: async () => pages[i++]! } as unknown as R2Bucket;
    expect(await pastasAlteradas(bucket, Date.parse("2026-11-12T08:00:00Z"))).toEqual(["a-b", "e-f"]);
    expect(i).toBe(2);
  });
});
