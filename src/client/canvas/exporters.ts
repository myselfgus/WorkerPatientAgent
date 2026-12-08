// Exportadores do canvas, no próprio navegador: Markdown → lâminas, DOCX (docx) e PPTX (pptxgenjs).
// As bibliotecas são importadas sob demanda, só quando o médico exporta.

export type Slide = { title: string; bullets: string[] };

const INK = "1A1A1A";
const TITLE_FONT = "Playfair Display";
const BODY_FONT = "Nunito";

/** Tira a marcação inline (negrito, itálico, código, links) para texto corrido. */
function plain(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(\*|_)(.+?)\1/g, "$2")
    .replace(/`([^`]*)`/g, "$1")
    .trim();
}

/** `# ` vira a capa, cada `## ` abre uma lâmina; itens (`- `, `* `, `1. `) e parágrafos viram tópicos. */
export function slidesFromMarkdown(md: string): Slide[] {
  const slides: Slide[] = [];
  let inFence = false;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !line || /^(-{3,}|\*{3,})$/.test(line)) continue;
    const heading = /^(#{1,2})\s+(.*)$/.exec(line);
    if (heading) {
      slides.push({ title: plain(heading[2]), bullets: [] });
      continue;
    }
    const item = /^(?:[-*+]|\d+[.)]|#{3,6})\s+(.*)$/.exec(line);
    const text = plain(item ? item[1] : line.replace(/^>\s?/, ""));
    if (!text) continue;
    if (!slides.length) slides.push({ title: "", bullets: [] });
    slides[slides.length - 1].bullets.push(text);
  }
  return slides;
}

type Run = { text: string; bold?: boolean; italics?: boolean };

/** Negrito e itálico inline em trechos. */
function runs(text: string): Run[] {
  const out: Run[] = [];
  const re = /(\*\*|__)(.+?)\1|(\*|_)(.+?)\3/g;
  let at = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > at) out.push({ text: plain(text.slice(at, m.index)) });
    out.push(m[2] !== undefined ? { text: plain(m[2]), bold: true } : { text: plain(m[4]), italics: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: plain(text.slice(at)) });
  return out.filter((r) => r.text);
}

/** Markdown → .docx com títulos em Playfair Display, corpo em Nunito, texto #1a1a1a. */
export async function toDocx(md: string, title: string): Promise<Blob> {
  const { Document, HeadingLevel, Packer, Paragraph, TextRun } = await import("docx");
  const levels = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3];
  const children: InstanceType<typeof Paragraph>[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) children.push(new Paragraph({ children: runs(para.join(" ")).map((r) => new TextRun(r)), spacing: { after: 160 } }));
    para = [];
  };
  let inFence = false;
  for (const raw of md.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("```")) {
      flush();
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      children.push(new Paragraph({ children: [new TextRun({ text: raw, font: "Roboto Mono" })] }));
      continue;
    }
    if (!line) {
      flush();
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (h) {
      flush();
      children.push(new Paragraph({ heading: levels[Math.min(h[1].length, 3) - 1], children: [new TextRun({ text: plain(h[2]) })] }));
    } else if (li) {
      flush();
      children.push(new Paragraph({ bullet: { level: 0 }, children: runs(li[1]).map((r) => new TextRun(r)) }));
    } else para.push(line.replace(/^>\s?/, ""));
  }
  flush();
  const heading = (size: number) => ({ run: { font: TITLE_FONT, color: INK, size }, paragraph: { spacing: { before: 240, after: 120 } } });
  const doc = new Document({
    title,
    creator: "WSK",
    styles: {
      default: {
        document: { run: { font: BODY_FONT, color: INK, size: 22 } },
        heading1: heading(40),
        heading2: heading(30),
        heading3: heading(26),
      },
    },
    sections: [{ children }],
  });
  return Packer.toBlob(doc);
}

/** Lâminas → .pptx 16:9, fundo branco, títulos em Playfair Display e tópicos em Nunito, texto #1a1a1a. */
export async function toPptx(slides: Slide[], title: string): Promise<Blob> {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE"; // 13,33 × 7,5 pol
  pptx.title = title;
  pptx.author = "WSK";
  (slides.length ? slides : [{ title, bullets: [] }]).forEach((s, i) => {
    const slide = pptx.addSlide();
    slide.background = { color: "FFFFFF" };
    if (i === 0 && !s.bullets.length) {
      slide.addText(s.title || title, { x: 0.8, y: 4.2, w: 11.7, h: 1.6, fontFace: TITLE_FONT, fontSize: 40, color: INK, valign: "bottom" });
      return;
    }
    slide.addText(s.title, { x: 0.8, y: 0.5, w: 11.7, h: 1.1, fontFace: TITLE_FONT, fontSize: 30, color: INK, valign: "bottom" });
    if (s.bullets.length)
      slide.addText(
        s.bullets.map((text) => ({ text, options: { bullet: true, breakLine: true } })),
        { x: 0.8, y: 1.9, w: 11.7, h: 5, fontFace: BODY_FONT, fontSize: 20, color: INK, valign: "top", paraSpaceAfter: 8 },
      );
  });
  const out = await pptx.write({ outputType: "blob" });
  return out instanceof Blob ? out : new Blob([out as ArrayBuffer], { type: "application/vnd.openxmlformats-officedocument.presentationml.presentation" });
}
