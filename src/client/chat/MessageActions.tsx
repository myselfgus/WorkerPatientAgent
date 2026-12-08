// Rodapé das mensagens: copiar, salvar na pasta, exportar, refazer, abrir no canvas (resposta);
// copiar e editar (mensagem do médico). Os efeitos (rede, download) ficam aqui; o texto vem de actions.ts.
import { useEffect, useState } from "react";
import { Icon } from "../icons";

/** Data de hoje em São Paulo (AAAA-MM-DD), a mesma usada pelo servidor nos documentos. */
export function todaySP(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
}

/** Baixa um texto como arquivo, sem passar pelo servidor. */
export function downloadText(name: string, text: string, type = "text/markdown;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Grava um Markdown em patients/<id>/arquivos/<tipo>/ e devolve o caminho relativo criado. */
export async function saveMarkdown(patientId: string, nome: string, conteudo: string): Promise<string> {
  const res = await fetch(`/api/patients/${encodeURIComponent(patientId)}/documentos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nome, formato: "md", conteudo }),
  });
  const body = (await res.json().catch(() => ({}))) as { caminho?: string; error?: string };
  if (!res.ok || !body.caminho) throw new Error(body.error ?? `Erro ${res.status}`);
  return body.caminho;
}

function CopyButton({ text, onToast }: { text: string; onToast: (t: string) => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      () => onToast("Não foi possível copiar. Permita o acesso à área de transferência."),
    );
  return (
    <button type="button" className="act" onClick={copy}>
      <Icon name={copied ? "checkCircle" : "copy"} size={16} />
      <span aria-live="polite">{copied ? "Copiado" : "Copiar"}</span>
    </button>
  );
}

export function AgentActions({
  text,
  onToast,
  onSave,
  onExport,
  onRedo,
  onOpenCanvas,
}: {
  text: string;
  onToast: (t: string) => void;
  onSave?: () => Promise<void>;
  onExport: () => void;
  onRedo?: () => void;
  onOpenCanvas?: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (!onSave) return;
    setSaving(true);
    try {
      await onSave();
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="msg-actions" role="group" aria-label="Ações da resposta">
      <CopyButton text={text} onToast={onToast} />
      {onSave && (
        <button type="button" className="act" onClick={save} disabled={saving}>
          <Icon name="diskette" size={16} />
          <span>{saving ? "Salvando…" : "Salvar"}</span>
        </button>
      )}
      <button type="button" className="act" onClick={onExport}>
        <Icon name="export" size={16} />
        <span>Exportar</span>
      </button>
      <span className="spacer" />
      {onOpenCanvas && (
        <button type="button" className="act" onClick={onOpenCanvas}>
          <Icon name="canvas" size={16} />
          <span>Abrir no canvas</span>
        </button>
      )}
      {onRedo && (
        <button type="button" className="act act--icon" onClick={onRedo} aria-label="Refazer resposta">
          <Icon name="refresh" size={16} />
        </button>
      )}
    </div>
  );
}

export function UserActions({ text, onEdit, onToast }: { text: string; onEdit: () => void; onToast: (t: string) => void }) {
  return (
    <div className="msg-actions msg-actions--user" role="group" aria-label="Ações da mensagem">
      <CopyButton text={text} onToast={onToast} />
      <button type="button" className="act" onClick={onEdit}>
        <Icon name="pen" size={16} />
        <span>Editar</span>
      </button>
    </div>
  );
}
