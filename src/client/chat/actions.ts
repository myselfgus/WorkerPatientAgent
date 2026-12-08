// Funções puras por trás das ações do chat (exportar, fontes, nome de arquivo).
import type { Part } from "./types";

export type ChatLine = { role: "user" | "assistant"; text: string };

/** Conversa em Markdown: título com a data e cada fala marcada por quem falou. */
export function conversationToMarkdown(title: string, messages: ChatLine[], date: string): string {
  const body = messages
    .filter((m) => m.text.trim())
    .map((m) => `**${m.role === "user" ? "Você" : "WSK"}:** ${m.text.trim()}`)
    .join("\n\n");
  return `# ${title} — ${date}\n\n${body}\n`;
}

function toolOf(part: Part): string | null {
  if (part.type === "dynamic-tool") return part.toolName ?? null;
  return part.type.startsWith("tool-") ? part.type.slice(5) : null;
}

/** Caminhos lidos pelo agente (ler_arquivo.caminho, ler_sessao.sessao), sem repetição, na ordem. */
export function sourcesFromParts(parts: Part[]): string[] {
  const seen = new Set<string>();
  for (const part of parts) {
    const tool = toolOf(part);
    const value = tool === "ler_arquivo" ? part.input?.caminho : tool === "ler_sessao" ? part.input?.sessao : undefined;
    if (typeof value === "string" && value) seen.add(value);
  }
  return [...seen];
}

export function downloadName(id: string, date: string, ext: string): string {
  return `wsk-${id}-${date}.${ext}`;
}

/** Tipo de aba do canvas para um caminho da pasta (pela extensão); o resto abre como documento. */
export function kindForPath(path: string): "md" | "pdf" | "docx" | "doc" {
  const ext = path.toLowerCase().split(".").pop();
  return ext === "md" || ext === "pdf" || ext === "docx" ? ext : "doc";
}

/** Relatório em Markdown dentro de uma resposta: bloco ```markdown que começa com `# `, ou o texto a partir
 *  do primeiro título `# `; null se não houver título de nível 1. */
export function reportMarkdown(text: string): string | null {
  const fenced = /```(?:markdown|md)?\n(# [\s\S]*?)\n```/.exec(text);
  if (fenced) return fenced[1].trim();
  const at = /^# /m.exec(text);
  return at ? text.slice(at.index).trim() : null;
}

/** Primeiro transcript legível (transcript.pdf|md|txt) direto dentro da pasta da consulta. */
export function transcriptIn<T extends { caminho: string }>(files: T[], folder: string): T | null {
  return files.find((f) => f.caminho.startsWith(`${folder}/`) && /^transcript\.(pdf|md|txt)$/i.test(f.caminho.slice(folder.length + 1))) ?? null;
}
