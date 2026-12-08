// Acesso do canvas à pasta do paciente: ler um arquivo, gravar em arquivos/<tipo>/ e baixar no navegador.

import { MAX_CANVAS_BYTES } from "../shell/layout";

export type DocFormat = "md" | "pdf" | "docx" | "pptx";

/** URL de leitura de um arquivo da pasta (cada segmento codificado; nada do paciente em query string). */
export function fileUrl(patientId: string, path: string): string {
  return `/api/patients/${encodeURIComponent(patientId)}/files/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** Busca um arquivo da pasta; "grande" (sem ler o corpo) acima do limite do canvas. O servidor não limita
 *  o download, só o canvas. */
export async function fetchFile(patientId: string, path: string): Promise<Response | "grande"> {
  const res = await fetch(fileUrl(patientId, path));
  if (!res.ok) throw new Error(res.status === 404 ? "Arquivo não encontrado." : `Erro ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_CANVAS_BYTES) {
    await res.body?.cancel().catch(() => {});
    return "grande";
  }
  return res;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Grava em patients/<id>/arquivos/<tipo>/ (Markdown como texto, o resto em base64) e devolve o caminho criado. */
export async function saveToFolder(patientId: string, nome: string, formato: DocFormat, conteudo: string | Blob): Promise<string> {
  const body = { nome, formato, conteudo: typeof conteudo === "string" ? conteudo : await blobToBase64(conteudo) };
  const res = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documentos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = (await res.json().catch(() => ({}))) as { caminho?: string; error?: string };
  if (!res.ok || !out.caminho) throw new Error(out.error ?? `Erro ${res.status}`);
  return out.caminho;
}

export function downloadBlob(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Nome de arquivo a partir de um título (sem acento, só letras, números e hífen). */
export function fileStem(title: string): string {
  return (
    title
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "documento"
  );
}
