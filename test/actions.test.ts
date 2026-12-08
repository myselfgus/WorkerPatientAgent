import { describe, expect, it } from "vitest";
import { conversationToMarkdown, downloadName, kindForPath, reportMarkdown, sourcesFromParts, transcriptIn } from "../src/client/chat/actions";

describe("conversationToMarkdown", () => {
  const md = conversationToMarkdown(
    "Ana",
    [
      { role: "user", text: "oi" },
      { role: "assistant", text: "olá" },
    ],
    "2026-10-13",
  );
  it("começa com título e data", () => {
    expect(md.startsWith("# Ana — 2026-10-13")).toBe(true);
  });
  it("marca quem falou", () => {
    expect(md).toContain("**Você:** oi");
    expect(md).toContain("**WSK:** olá");
  });
  it("mantém a ordem das falas", () => {
    expect(md.indexOf("**Você:** oi")).toBeLessThan(md.indexOf("**WSK:** olá"));
  });
});

describe("sourcesFromParts", () => {
  it("junta caminhos de ler_arquivo e ler_sessao, sem repetição, na ordem", () => {
    const parts = [
      { type: "text", text: "x" },
      { type: "tool-ler_arquivo", input: { caminho: "MEMORY.md" } },
      { type: "tool-ler_sessao", input: { sessao: "2026-10-10" } },
      { type: "tool-ler_arquivo", input: { caminho: "MEMORY.md" } },
      { type: "tool-buscar", input: { termo: "dor" } },
      { type: "dynamic-tool", toolName: "ler_arquivo", input: { caminho: "a/b.pdf" } },
    ];
    expect(sourcesFromParts(parts)).toEqual(["MEMORY.md", "2026-10-10", "a/b.pdf"]);
  });
  it("ignora entradas sem caminho de texto", () => {
    expect(sourcesFromParts([{ type: "tool-ler_arquivo", input: {} }, { type: "tool-ler_sessao" }])).toEqual([]);
  });
});

describe("downloadName", () => {
  it("monta wsk-<id>-<data>.<ext>", () => {
    expect(downloadName("ana-silva", "2026-10-13", "md")).toBe("wsk-ana-silva-2026-10-13.md");
  });
});

describe("kindForPath", () => {
  it("escolhe o visualizador pela extensão", () => {
    expect(kindForPath("a/b.PDF")).toBe("pdf");
    expect(kindForPath("MEMORY.md")).toBe("md");
    expect(kindForPath("x.docx")).toBe("docx");
    expect(kindForPath("2026-05-04_1")).toBe("doc");
  });
});

describe("reportMarkdown", () => {
  it("devolve o Markdown a partir do primeiro título # ", () => {
    expect(reportMarkdown("Segue o relatório:\n\n# Relatório\n\n## A\ntexto")).toBe("# Relatório\n\n## A\ntexto");
  });
  it("aceita bloco ```markdown que começa com # ", () => {
    expect(reportMarkdown("Aqui:\n```markdown\n# T\n\nx\n```\nfim")).toBe("# T\n\nx");
  });
  it("null quando não há título de nível 1", () => {
    expect(reportMarkdown("## só seção\ntexto")).toBeNull();
  });
});

describe("transcriptIn", () => {
  const files = [
    { caminho: "MEMORY.md", bytes: 1 },
    { caminho: "2026-05-04_1/audio.json", bytes: 2 },
    { caminho: "2026-05-04_1/transcript.md", bytes: 3 },
    { caminho: "2026-05-04_1/transcript.pdf", bytes: 4 },
    { caminho: "2026-05-04_10/transcript.txt", bytes: 5 },
  ];
  it("escolhe o primeiro transcript.(pdf|md|txt) da pasta", () => {
    expect(transcriptIn(files, "2026-05-04_1")).toEqual({ caminho: "2026-05-04_1/transcript.md", bytes: 3 });
  });
  it("não confunde pastas com o mesmo prefixo", () => {
    expect(transcriptIn(files, "2026-05-04_10")).toEqual({ caminho: "2026-05-04_10/transcript.txt", bytes: 5 });
  });
  it("null quando a pasta não tem transcript legível", () => {
    expect(transcriptIn(files, "2026-06-01_1")).toBeNull();
  });
});
