// Coluna do canvas (folha de baixo no celular): abas do que está aberto e o visualizador de cada uma.
// Carregado sob demanda (lazy) pelo app; cada visualizador também, para o PDF não puxar o editor e vice-versa.
// As abas inativas ficam montadas e escondidas (hidden): o editor não perde o texto ao trocar de aba.
// (<Activity hidden> desmontaria os efeitos e o TipTap destruiria o editor, voltando ao conteúdo inicial.)
import { type KeyboardEvent, Suspense, lazy, useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import type { CanvasItem, LayoutAction, OpenItem } from "../shell/layout";
import { Unsupported } from "./Unsupported";

const PdfView = lazy(() => import("./PdfView"));
const DocEditor = lazy(() => import("./DocEditor"));
const SlidesView = lazy(() => import("./SlidesView"));
const WebView = lazy(() => import("./WebView"));

export type CanvasProps = {
  /** Coluna fechada com abas abertas: continua montada, só escondida. */
  hidden: boolean;
  items: CanvasItem[];
  active: string | null;
  dispatch: (a: LayoutAction) => void;
  patientId: string | null;
  /** Fechamento pendente: abas não abrem nem fecham até o diálogo ser respondido. */
  locked: boolean;
  /** Põe um texto no composer do chat. */
  onAsk: (text: string) => void;
  onToast: (t: string) => void;
  onOpen: (item: OpenItem) => void;
};

const TEXT_EXT = ["md", "txt"];
const extOf = (path: string) => path.toLowerCase().split("/").pop()?.split(".").slice(1).pop() ?? "";

export default function Canvas({ hidden, items, active, dispatch, patientId, locked, onAsk, onToast, onOpen }: CanvasProps) {
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [menu, setMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const activeIndex = items.findIndex((i) => i.id === active);
  const current = items[activeIndex] ?? null;

  useEffect(() => {
    if (!menu) return;
    const close = (e: PointerEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false);
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);

  // Tablist com tabindex itinerante: setas, Home e End trocam de aba (ativação automática).
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!items.length || locked) return;
    const i = Math.max(activeIndex, 0);
    const n = items.length;
    const next = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (next < 0) return;
    e.preventDefault();
    dispatch({ type: "activate", id: items[next].id });
    tabRefs.current[next]?.focus();
  };

  const newDoc = () => {
    setMenu(false);
    onOpen({ kind: "doc", title: "Documento novo", content: "" });
  };
  const newWeb = () => {
    setMenu(false);
    onOpen({ kind: "web", title: "Navegador" });
  };

  return (
    <section className="col col--canvas ws-rail fg-rail" aria-label="Canvas" hidden={hidden}>
      <span className="sheet-grip" aria-hidden />
      <div className="canvas-bar">
        <div className="canvas-tabs" role="tablist" aria-label="Abertos no canvas" onKeyDown={onTabKey}>
          {items.map((item, i) => (
            <button
              key={item.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`canvas-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={item.id === active}
              aria-controls={`canvas-panel-${i}`}
              tabIndex={item.id === active ? 0 : -1}
              className={`pill${item.id === active ? " is-active" : ""}`}
              disabled={locked}
              onClick={() => dispatch({ type: "activate", id: item.id })}
            >
              {item.title}
              {item.dirty && (
                <>
                  <span aria-hidden> •</span>
                  <span className="sr-only"> (não salvo)</span>
                </>
              )}
            </button>
          ))}
        </div>
        <div className="canvas-new" ref={menuRef} onKeyDown={(e) => e.key === "Escape" && menu && (e.stopPropagation(), setMenu(false))}>
          <button type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon" aria-label="Novo no canvas" aria-haspopup="menu" aria-expanded={menu} disabled={locked} onClick={() => setMenu((m) => !m)}>
            <Icon name="addCircle" />
          </button>
          {menu && (
            <div className="canvas-menu overlay" role="menu">
              <button type="button" role="menuitem" onClick={newDoc}>
                <Icon name="document" size={16} />
                Documento em branco
              </button>
              <button type="button" role="menuitem" onClick={newWeb}>
                <Icon name="search" size={16} />
                Abrir página da web
              </button>
            </div>
          )}
        </div>
        {current && (
          <button type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon" aria-label={`Fechar ${current.title}`} disabled={locked} onClick={() => dispatch({ type: "requestClose", id: current.id })}>
            <Icon name="close" />
          </button>
        )}
        <button type="button" className="ws-btn fg-btn ws-btn--ghost fg-btn--ghost ws-btn--icon fg-btn--icon canvas-close" aria-label="Fechar canvas" onClick={() => dispatch({ type: "toggleCanvas" })}>
          <Icon name="canvas" />
        </button>
      </div>
      {items.length === 0 && (
        <div className="canvas-body">
          <div className="empty">
            <h2>Nada aberto no canvas</h2>
            <p>Abra uma fonte na coluna da esquerda ou uma resposta do agente.</p>
          </div>
        </div>
      )}
      {items.map((item, i) => (
        <div key={item.id} className="canvas-panel" id={`canvas-panel-${i}`} role="tabpanel" aria-labelledby={`canvas-tab-${i}`} hidden={item.id !== active}>
          <Suspense fallback={<p className="pending canvas-pending">Abrindo…</p>}>
            <Viewer item={item} patientId={patientId} dispatch={dispatch} onAsk={onAsk} onToast={onToast} onOpen={onOpen} />
          </Suspense>
        </div>
      ))}
    </section>
  );
}

function Viewer({ item, patientId, dispatch, onAsk, onToast, onOpen }: { item: CanvasItem } & Pick<CanvasProps, "patientId" | "dispatch" | "onAsk" | "onToast" | "onOpen">) {
  if (item.tooLarge) return <Unsupported item={item} patientId={patientId} />;
  if (item.path && !patientId) return <Unsupported item={item} patientId={null} />;
  const ext = item.path ? extOf(item.path) : "";
  if (item.kind === "pdf" || ext === "pdf") return <PdfView item={item} patientId={patientId!} onAsk={onAsk} />;
  if (item.kind === "doc" || item.kind === "md" || item.kind === "docx") {
    if (item.path && ext !== "docx" && !TEXT_EXT.includes(ext)) return <Unsupported item={item} patientId={patientId} />;
    return <DocEditor item={item} patientId={patientId} dispatch={dispatch} onToast={onToast} onOpen={onOpen} />;
  }
  if (item.kind === "web") return <WebView item={item} onAsk={onAsk} />;
  if (item.kind === "slides") return <SlidesView item={item} patientId={patientId} onToast={onToast} />;
  return <Unsupported item={item} patientId={patientId} />;
}
