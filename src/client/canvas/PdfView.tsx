// PDF da pasta com pdf.js: miniaturas à esquerda, página atual num <canvas>, contador n / total.
import { GlobalWorkerOptions, type PDFDocumentProxy, getDocument } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import type { CanvasItem } from "../shell/layout";
import { Unsupported } from "./Unsupported";
import { fetchFile } from "./files";

GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

type State = { kind: "loading" } | { kind: "grande" } | { kind: "error"; message: string } | { kind: "ok"; doc: PDFDocumentProxy };

export default function PdfView({ item, patientId, onAsk }: { item: CanvasItem; patientId: string; onAsk: (text: string) => void }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [page, setPage] = useState(1);
  const path = item.path ?? "";

  useEffect(() => {
    let live = true;
    let destroy: (() => void) | null = null;
    fetchFile(patientId, path)
      .then(async (res) => {
        if (res === "grande") return live && setState({ kind: "grande" });
        const data = new Uint8Array(await res.arrayBuffer());
        if (!live) return;
        // task.destroy() também destrói o documento carregado (e o worker dele).
        const task = getDocument({ data });
        destroy = () => void task.destroy();
        const doc = await task.promise;
        if (live) setState({ kind: "ok", doc });
      })
      .catch((err: Error) => live && setState({ kind: "error", message: err.message || "Não foi possível abrir o PDF." }));
    return () => {
      live = false;
      destroy?.();
    };
  }, [patientId, path]);

  if (state.kind === "grande") return <Unsupported item={{ ...item, tooLarge: true }} patientId={patientId} />;
  const total = state.kind === "ok" ? state.doc.numPages : 0;
  const go = (n: number) => setPage(Math.min(Math.max(n, 1), total || 1));

  return (
    <>
      <div className="canvas-tools">
        <span className="meta canvas-path">{path}</span>
        <span className="spacer" />
        <button type="button" className="act act--icon" aria-label="Página anterior" disabled={page <= 1} onClick={() => go(page - 1)}>
          <Icon name="chevronLeft" size={16} />
        </button>
        <span className="counter" aria-live="polite">
          {total ? `${page} / ${total}` : "– / –"}
        </span>
        <button type="button" className="act act--icon" aria-label="Próxima página" disabled={page >= total} onClick={() => go(page + 1)}>
          <Icon name="chevronRight" size={16} />
        </button>
        <button type="button" className="act" onClick={() => onAsk(`Sobre ${path}: `)}>
          <Icon name="chat" size={16} />
          <span>Perguntar sobre este PDF</span>
        </button>
      </div>
      {state.kind === "loading" && <p className="pending canvas-pending">Abrindo o PDF…</p>}
      {state.kind === "error" && <p className="error canvas-pending">{state.message}</p>}
      {state.kind === "ok" && (
        <div className="pdf">
          <ol className="pdf-thumbs" aria-label="Páginas">
            {Array.from({ length: total }, (_, i) => (
              <li key={i}>
                <Thumb doc={state.doc} n={i + 1} current={page === i + 1} onPick={() => setPage(i + 1)} />
              </li>
            ))}
          </ol>
          <PageCanvas doc={state.doc} n={page} />
        </div>
      )}
    </>
  );
}

/** Renderiza a página n na largura do contêiner (nítida em telas de alta densidade). */
function PageCanvas({ doc, n }: { doc: PDFDocumentProxy; n: number }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!width || !canvas.current) return;
    let cancel: (() => void) | null = null;
    let live = true;
    doc.getPage(n).then((p) => {
      if (!live || !canvas.current) return;
      const base = p.getViewport({ scale: 1 });
      const dpr = Math.min(devicePixelRatio || 1, 2);
      const viewport = p.getViewport({ scale: (width / base.width) * dpr });
      const c = canvas.current;
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      c.style.width = `${width}px`;
      c.style.height = `${Math.floor(viewport.height / dpr)}px`;
      const task = p.render({ canvas: c, viewport });
      cancel = () => task.cancel();
      task.promise.catch(() => {});
    });
    return () => {
      live = false;
      cancel?.();
    };
  }, [doc, n, width]);

  return (
    <div className="pdf-page" ref={box}>
      <canvas ref={canvas} role="img" aria-label={`Página ${n} de ${doc.numPages}`} />
    </div>
  );
}

/** Miniatura que só renderiza quando entra na tela. */
function Thumb({ doc, n, current, onPick }: { doc: PDFDocumentProxy; n: number; current: boolean; onPick: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    if (!el || seen) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setSeen(true));
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen) return;
    let cancel: (() => void) | null = null;
    doc.getPage(n).then((p) => {
      const c = canvas.current;
      if (!c) return;
      const viewport = p.getViewport({ scale: 128 / p.getViewport({ scale: 1 }).width });
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      const task = p.render({ canvas: c, viewport });
      cancel = () => task.cancel();
      task.promise.catch(() => {});
    });
    return () => cancel?.();
  }, [seen, doc, n]);

  return (
    <button type="button" className={`pdf-thumb${current ? " is-active" : ""}`} aria-label={`Página ${n}`} aria-current={current ? "page" : undefined} onClick={onPick}>
      <canvas ref={canvas} />
    </button>
  );
}
