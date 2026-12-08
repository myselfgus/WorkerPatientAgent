// Arquivo grande demais ou de tipo que o canvas não mostra: avisa e oferece o download.
import { Icon } from "../icons";
import type { CanvasItem } from "../shell/layout";
import { fileUrl } from "./files";

export function Unsupported({ item, patientId }: { item: CanvasItem; patientId: string | null }) {
  return (
    <div className="canvas-body">
      <div className="canvas-paper">
        <p className="eyebrow">{item.tooLarge ? "Arquivo grande demais" : "Formato sem visualizador"}</p>
        <h2>Não dá para abrir este arquivo aqui</h2>
        {item.path && <p className="meta">{item.path}</p>}
        {item.path && patientId && (
          <a className="ws-btn fg-btn ws-btn--outline fg-btn--outline canvas-download" href={fileUrl(patientId, item.path)} download={item.path.split("/").pop()}>
            <Icon name="download" />
            Baixar
          </a>
        )}
      </div>
    </div>
  );
}
