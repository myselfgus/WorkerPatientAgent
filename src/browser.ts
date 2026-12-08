// Browser Rendering: lê uma página pública em modo leitura (texto + captura) e gera PDF dos documentos
// com as fontes do NovoCOR. Nada do paciente sai daqui: a leitura só recebe a URL digitada pelo médico.
import puppeteer, { type HTTPRequest } from "@cloudflare/puppeteer";
import tokensCss from "./client/tokens.css?raw";
import { isReadableUrl } from "./files-api";

const ORIGIN = "https://ask.exemplo.dev";
export const FONT_BASE = `${ORIGIN}/fonts/`;
const TIMEOUT = 20_000;
const MAX_MARKDOWN = 200_000;

/** URL recusada (interna, privada ou redirecionada para dentro). */
export class UrlRecusada extends Error {
  override name = "UrlRecusada";
}

const navigable = (raw: string) => raw.startsWith("data:") || raw.startsWith("blob:") || isReadableUrl(raw) !== null;

/** Texto da página → Markdown simples: título, linhas aparadas, no máximo uma linha em branco seguida. */
export function textToMarkdown(titulo: string, texto: string): string {
  const body = texto
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return `${titulo ? `# ${titulo}\n\n` : ""}${body}`.slice(0, MAX_MARKDOWN);
}

export async function readPage(env: Env, url: URL): Promise<{ titulo: string; markdown: string; capturaBase64: string }> {
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    // Toda requisição (inclusive cada salto de redirect) passa por isReadableUrl; as internas são abortadas.
    let blockedNavigation = false;
    await page.setRequestInterception(true);
    page.on("request", (req: HTTPRequest) => {
      if (navigable(req.url())) return void req.continue().catch(() => {});
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) blockedNavigation = true;
      void req.abort("accessdenied").catch(() => {});
    });
    try {
      await page.goto(url.href, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 5000 }).catch(() => {});
    } catch (err) {
      if (blockedNavigation) throw new UrlRecusada();
      throw err;
    }
    if (blockedNavigation || !isReadableUrl(page.url())) throw new UrlRecusada();
    const read = (await page.evaluate("({ titulo: document.title || '', texto: document.body ? document.body.innerText : '' })")) as { titulo: string; texto: string };
    const capturaBase64 = (await page.screenshot({ type: "jpeg", quality: 60, encoding: "base64" })) as string;
    const titulo = read.titulo.trim() || url.hostname;
    return { titulo, markdown: textToMarkdown(titulo, read.texto), capturaBase64 };
  } finally {
    await browser.close();
  }
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Documento do TipTap dentro de um template próprio: tokens do NovoCOR, fontes do próprio domínio e CSP
 *  que só deixa estilo inline e as fontes. */
export function pdfTemplate(html: string, titulo: string): string {
  const tokens = tokensCss.replaceAll('url("/fonts/', `url("${FONT_BASE}`);
  return `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src ${FONT_BASE}; img-src data:">
<title>${escapeHtml(titulo)}</title>
<style>
${tokens}
@page { size: A4; margin: 22mm 20mm; }
html { background: #fff; }
body { margin: 0; font-family: var(--font-sans); font-weight: 300; font-size: 11pt; line-height: 1.6; color: #1a1a1a; }
h1, h2, h3, h4 { font-family: var(--font-serif); font-weight: 400; line-height: 1.25; margin: 1.2em 0 0.4em; break-after: avoid; }
h1 { font-size: 22pt; margin-top: 0; }
h2 { font-size: 15pt; }
h3 { font-size: 12.5pt; }
p { margin: 0 0 0.7em; }
strong { font-family: var(--font-emphasis); font-weight: 700; }
code, pre { font-family: var(--font-mono); font-size: 9.5pt; }
pre { white-space: pre-wrap; padding: 8pt 10pt; border: 1px solid var(--border); border-radius: 6px; }
blockquote { margin: 0 0 0.7em; padding-left: 12pt; border-left: 2px solid var(--border); color: var(--muted-foreground); }
hr { border: 0; height: 1px; background: var(--border); margin: 1.2em 0; }
ul, ol { padding-left: 1.4em; }
</style>
</head>
<body>
${html}
</body>
</html>`;
}

/** Fonte pedida pela página do PDF: servida dos assets do próprio Worker (não depende do Access do domínio). */
async function serveFont(env: Env, req: HTTPRequest) {
  const res = await env.ASSETS.fetch(new Request(req.url()));
  if (!res.ok) return req.abort("failed");
  return req.respond({ status: 200, contentType: "font/woff2", body: new Uint8Array(await res.arrayBuffer()) });
}

export async function renderPdf(env: Env, html: string, titulo = "Documento"): Promise<ArrayBuffer> {
  const doc = pdfTemplate(html, titulo);
  const address = `${ORIGIN}/__wsk-pdf__/${crypto.randomUUID()}`;
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const page = await browser.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    // A página é entregue pela interceptação (sem rede); fora as fontes, toda requisição é abortada.
    page.on("request", (req: HTTPRequest) => {
      const u = req.url();
      const answer =
        u === address
          ? req.respond({ status: 200, contentType: "text/html; charset=utf-8", body: doc })
          : u.startsWith(FONT_BASE)
            ? serveFont(env, req)
            : req.abort("blockedbyclient");
      void answer.catch(() => {});
    });
    await page.goto(address, { waitUntil: "networkidle0", timeout: TIMEOUT });
    const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
    return pdf.buffer.slice(pdf.byteOffset, pdf.byteOffset + pdf.byteLength) as ArrayBuffer;
  } finally {
    await browser.close();
  }
}
