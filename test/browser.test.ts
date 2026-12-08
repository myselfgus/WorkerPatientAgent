import { describe, expect, it } from "vitest";
import { FONT_BASE, pdfTemplate, textToMarkdown } from "../src/browser";

describe("textToMarkdown", () => {
  it("põe o título e junta linhas em branco", () => {
    expect(textToMarkdown("Página", "  a   b \n\n\n\n c ")).toBe("# Página\n\na b\n\nc");
  });
});

describe("pdfTemplate", () => {
  const doc = pdfTemplate("<h1>Relatório</h1>", 'A <b>"x"</b>');
  it("aponta as fontes para o domínio do WSK", () => {
    expect(FONT_BASE).toBe("https://ask.exemplo.dev/fonts/");
    expect(doc).toContain(`url("${FONT_BASE}Nunito-latin.woff2")`);
    expect(doc).not.toContain('url("/fonts/');
  });
  it("traz as variáveis do tokens.css e o HTML do editor", () => {
    expect(doc).toContain("--font-serif");
    expect(doc).toContain("<h1>Relatório</h1>");
  });
  it("escapa o título", () => {
    expect(doc).toContain("<title>A &#60;b&#62;&#34;x&#34;&#60;/b&#62;</title>");
  });
  it("CSP só libera estilo inline e as fontes", () => {
    expect(doc).toContain(`default-src 'none'; style-src 'unsafe-inline'; font-src ${FONT_BASE}`);
  });
});
