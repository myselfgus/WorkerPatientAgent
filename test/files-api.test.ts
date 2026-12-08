import { describe, expect, it } from "vitest";
import { contentTypeFor, documentKey, isReadableUrl, logPath, parseFilePath } from "../src/files-api";

describe("parseFilePath", () => {
  it("aceita caminho relativo seguro com extensão conhecida", () => {
    expect(parseFilePath("ana-silva", "2026-10-10/transcript.pdf")).toBe("2026-10-10/transcript.pdf");
  });

  it("decodifica percent-encoding uma vez", () => {
    expect(parseFilePath("ana-silva", "2026-10-10/nota%20final.md")).toBe("2026-10-10/nota final.md");
  });

  it("recusa caminhos inválidos", () => {
    for (const bad of ["../outro/x.md", "%2e%2e/x.md", "/abs.md", "a//b.md", "a\\b.md", "a%5Cb.md", "./x.md", "x.exe", "", "%zz.md", "a%00.md"]) {
      expect(parseFilePath("ana-silva", bad), bad).toBeNull();
    }
  });
});

describe("contentTypeFor", () => {
  it("mapeia extensões conhecidas", () => {
    expect(contentTypeFor("a.pdf")).toBe("application/pdf");
    expect(contentTypeFor("a.DOCX")).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    expect(contentTypeFor("a.pptx")).toBe("application/vnd.openxmlformats-officedocument.presentationml.presentation");
    expect(contentTypeFor("a.md")).toBe("text/markdown; charset=utf-8");
    expect(contentTypeFor("a.txt")).toBe("text/plain; charset=utf-8");
    expect(contentTypeFor("a.json")).toBe("application/json");
    expect(contentTypeFor("a.png")).toBe("image/png");
    expect(contentTypeFor("a.jpg")).toBe("image/jpeg");
    expect(contentTypeFor("a.jpeg")).toBe("image/jpeg");
  });

  it("devolve null para o resto", () => {
    expect(contentTypeFor("a.exe")).toBeNull();
    expect(contentTypeFor("semextensao")).toBeNull();
  });
});

describe("documentKey", () => {
  it("monta a chave com slug sem acento", () => {
    expect(documentKey("ana-silva", "Relatório — 10 out", "2026-10-13", "md")).toBe("patients/ana-silva/arquivos/outros/2026-10-13-relatorio-10-out.md");
  });

  it("acrescenta sufixo numérico", () => {
    expect(documentKey("ana-silva", "x", "2026-10-13", "pdf", 2)).toBe("patients/ana-silva/arquivos/outros/2026-10-13-x-2.pdf");
  });

  it("usa 'documento' quando o slug fica vazio", () => {
    expect(documentKey("ana-silva", "—!", "2026-10-13", "md")).toBe("patients/ana-silva/arquivos/outros/2026-10-13-documento.md");
  });

  it("lança erro para id, data ou sufixo inválidos", () => {
    expect(() => documentKey("../x", "a", "2026-10-13", "md")).toThrow();
    expect(() => documentKey("", "a", "2026-10-13", "md")).toThrow();
    expect(() => documentKey("ana-silva", "a", "13/10/2026", "md")).toThrow();
    expect(() => documentKey("ana-silva", "a", "2026-10-13", "md", 1)).toThrow();
    expect(() => documentKey("ana-silva", "a", "2026-10-13", "md", 2.5)).toThrow();
  });

  it("limita o slug a 60 caracteres", () => {
    const key = documentKey("a", "x".repeat(100), "2026-10-13", "docx");
    expect(key).toBe(`patients/a/arquivos/outros/2026-10-13-${"x".repeat(60)}.docx`);
  });
});

describe("isReadableUrl", () => {
  it("aceita URL pública", () => {
    expect(isReadableUrl("https://pubmed.ncbi.nlm.nih.gov/1")?.hostname).toBe("pubmed.ncbi.nlm.nih.gov");
    expect(isReadableUrl("http://example.com/x")?.protocol).toBe("http:");
  });

  it("recusa o que é interno, privado ou inseguro", () => {
    const bad = [
      "file:///etc/passwd", "http://localhost:8787", "http://app.localhost", "http://10.0.0.1", "http://172.16.0.1",
      "http://172.31.255.255", "http://192.168.1.1", "http://127.0.0.1", "http://127.1.2.3", "http://169.254.169.254",
      "http://0.0.0.0", "http://[::1]/", "http://[fc00::1]/", "http://[fd12::1]/", "http://[fe80::1]/",
      "https://ask.exemplo.dev/api/patients", "https://exemplo.dev", "https://x.workers.dev", "https://u:p@site.com",
      "https://u@site.com", "http://2130706433", "http://0x7f.1", "http://0177.0.0.1", "http://127.0.0.1.", "http://localhost.",
      "http://localhost..", "http://[::ffff:127.0.0.1]", "http://[0:0:0:0:0:0:0:1]", "http://[::127.0.0.1]", "http://[64:ff9b::a00:1]",
      "http://[64:ff9b::127.0.0.1]", "http://[2002:7f00:1::]", "http://100.100.100.200", "http://100.64.0.1", "http://192.0.0.1",
      "http://198.18.0.1", "http://224.0.0.1", "http://255.255.255.255", "javascript:alert(1)", "não é url", "",
    ];
    for (const u of bad) expect(isReadableUrl(u), u).toBeNull();
  });

  it("aceita IPs públicos próximos das faixas privadas", () => {
    expect(isReadableUrl("http://172.15.0.1")).not.toBeNull();
    expect(isReadableUrl("http://172.32.0.1")).not.toBeNull();
    expect(isReadableUrl("http://100.63.0.1")).not.toBeNull();
    expect(isReadableUrl("http://[2606:4700::1111]")).not.toBeNull();
    expect(isReadableUrl("https://notexemplo.dev")).not.toBeNull();
  });
});

describe("logPath", () => {
  it("mascara o id do paciente nas rotas de API e de agente", () => {
    expect(logPath("/api/patients/ana-silva/files/2026/transcript.pdf")).toBe("/api/patients/:id/...");
    expect(logPath("/agents/patient-agent/ana-silva")).toBe("/agents/patient-agent/:id");
    expect(logPath("/agents/patient-agent/ana-silva/get-messages")).toBe("/agents/patient-agent/:id/...");
    expect(logPath("/api/ask")).toBe("/api/ask");
  });
});
