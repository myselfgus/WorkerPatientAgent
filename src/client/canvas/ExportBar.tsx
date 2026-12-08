// Faixa que aparece depois de exportar: Baixar no aparelho ou Salvar na pasta do paciente.
import { useState } from "react";
import { Icon } from "../icons";
import { type DocFormat, downloadBlob, fileStem, saveToFolder } from "./files";

export type Exported = { blob: Blob; title: string; formato: Exclude<DocFormat, "md"> };

export function ExportBar({ result, patientId, onToast, onClose }: { result: Exported; patientId: string | null; onToast: (t: string) => void; onClose: () => void }) {
  const [saving, setSaving] = useState(false);
  const name = `${fileStem(result.title)}.${result.formato}`;
  const save = async () => {
    if (!patientId) return;
    setSaving(true);
    try {
      onToast(`Salvo em ${await saveToFolder(patientId, result.title, result.formato, result.blob)}`);
      onClose();
    } catch (err) {
      onToast(`Não foi possível salvar: ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="export-bar" role="group" aria-label={`${result.formato.toUpperCase()} pronto`}>
      <span className="meta">{name}</span>
      <span className="spacer" />
      <button type="button" className="act" onClick={() => downloadBlob(name, result.blob)}>
        <Icon name="download" size={16} />
        <span>Baixar</span>
      </button>
      {patientId && (
        <button type="button" className="act" onClick={save} disabled={saving}>
          <Icon name="diskette" size={16} />
          <span>{saving ? "Salvando…" : "Salvar na pasta"}</span>
        </button>
      )}
      <button type="button" className="act act--icon" aria-label="Fechar exportação" onClick={onClose}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
